import { randomBytes } from "node:crypto"
import bcrypt from "bcryptjs"
import { query } from "@/lib/db"
import { publicAvatarUrl, removeAvatarFiles, writeAvatarFile } from "@/lib/server/user-avatar"

export type PagePermissions = {
  ma?: boolean
  classic?: boolean
  mom?: boolean
  /** 勾选后：该账户的 API Key 可调用 MOM数据API（交易流水与已计算风险指标） */
  momDataApi?: boolean
  aiKnowledge?: boolean
  aiResearcher?: boolean
  pfOperations?: boolean
  pfInvestmentAlt?: boolean
  pfInvestmentPool?: boolean
  pfTraderManage?: boolean
  pfCompareAccount?: boolean
  /** 勾选后：可登录子账户量化交易系统。管理员默认可用。 */
  tradingDesk?: boolean
  /** 指令模块角色：基金经理 / 总经理 / 产品运维（旧字段，兼容单角色） */
  instructionRole?: "fund_manager" | "general_manager" | "ops" | ""
  /** 指令模块角色列表；一个账户可同时担任多个角色 */
  instructionRoles?: Array<"fund_manager" | "general_manager" | "ops">
  /** 指令流程中展示的角色姓名 */
  instructionRoleName?: string
}

export type StoredUser = {
  id: string
  email: string
  name: string
  role: "admin" | "user"
  permissions: PagePermissions
  passwordHash: string
  api_key?: string | null
  /** Separate from the fund-data key. Only issued from the MOM数据API page. */
  mom_api_key?: string | null
  avatar_url: string | null
}

type DbRow = {
  id: string
  email: string
  name: string
  role: "admin" | "user"
  permissions: PagePermissions | string | null
  password_hash: string
  api_key?: string | null
  mom_api_key?: string | null
  avatar_updated_at?: string | Date | null
}

const API_KEY_PREFIX = "mf_"
const MOM_API_KEY_PREFIX = "mk_"

export function generateFundDataApiKey(): string {
  return `${API_KEY_PREFIX}${randomBytes(20).toString("hex")}`
}

export function generateMomDataApiKey(): string {
  return `${MOM_API_KEY_PREFIX}${randomBytes(24).toString("hex")}`
}

function parsePermissions(raw: PagePermissions | string | null | undefined): PagePermissions {
  if (!raw) return {}
  if (typeof raw === "string") {
    try { return JSON.parse(raw) } catch { return {} }
  }
  return raw
}

function rowToUser(row: DbRow): StoredUser {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    permissions: parsePermissions(row.permissions),
    passwordHash: row.password_hash,
    api_key: row.api_key ?? null,
    mom_api_key: row.mom_api_key ?? null,
    avatar_url: publicAvatarUrl(row.id, row.avatar_updated_at),
  }
}

// Singleton init promise — safe against concurrent requests and hot reloads
let initPromise: Promise<void> | null = null

function ensureTable(): Promise<void> {
  if (!initPromise) initPromise = _initTable().catch((e) => { initPromise = null; throw e })
  return initPromise
}

async function _initTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS auth_users (
      id            TEXT PRIMARY KEY,
      email         TEXT UNIQUE NOT NULL,
      name          TEXT NOT NULL,
      role          TEXT NOT NULL DEFAULT 'user',
      permissions   JSONB NOT NULL DEFAULT '{}',
      password_hash TEXT NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)
  const columns = await query<{ column_name: string }>(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'auth_users'
        AND column_name = 'permissions'`,
  )
  if (columns.length === 0) {
    await query(`ALTER TABLE auth_users ADD COLUMN permissions JSONB NOT NULL DEFAULT '{}'`)
  }
  const apiKeyCols = await query<{ column_name: string }>(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'auth_users'
        AND column_name = 'api_key'`,
  )
  if (apiKeyCols.length === 0) {
    await query(`ALTER TABLE auth_users ADD COLUMN api_key TEXT`)
  }
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS auth_users_api_key_uq ON auth_users (api_key) WHERE api_key IS NOT NULL`)
  const momKeyCols = await query<{ column_name: string }>(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'auth_users'
        AND column_name = 'mom_api_key'`,
  )
  if (momKeyCols.length === 0) {
    await query(`ALTER TABLE auth_users ADD COLUMN mom_api_key TEXT`)
  }
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS auth_users_mom_api_key_uq ON auth_users (mom_api_key) WHERE mom_api_key IS NOT NULL`)
  const avatarCols = await query<{ column_name: string }>(
    `SELECT column_name
       FROM information_schema.columns
      WHERE table_schema = current_schema()
        AND table_name = 'auth_users'
        AND column_name = 'avatar_updated_at'`,
  )
  if (avatarCols.length === 0) {
    await query(`ALTER TABLE auth_users ADD COLUMN avatar_updated_at TIMESTAMPTZ`)
  }
  await _seedIfEmpty()
}

async function _seedIfEmpty() {
  const rows = await query<{ count: string }>(`SELECT COUNT(*) AS count FROM auth_users`)
  const count = parseInt(rows[0]?.count ?? "0", 10)
  if (count > 0) return

  // Attempt one-time migration from legacy JSON file
  try {
    const { promises: fs } = await import("fs")
    const nodePath = await import("path")
    const candidates = [
      nodePath.join(process.cwd(), "data", "users.json"),
      nodePath.join(process.cwd(), "..", "data", "users.json"),
    ]
    for (const file of candidates) {
      try {
        const raw = await fs.readFile(file, "utf8")
        const users: StoredUser[] = JSON.parse(raw)
        if (Array.isArray(users) && users.length > 0) {
          for (const u of users) {
            await query(
              `INSERT INTO auth_users (id, email, name, role, password_hash)
               VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING`,
              [u.id, u.email, u.name, u.role, u.passwordHash],
            )
          }
          return
        }
      } catch {}
    }
  } catch {}

  // Seed default admin from env
  const adminName = process.env.ADMIN_DEFAULT_NAME || "cshen"
  const adminEmail = process.env.ADMIN_DEFAULT_EMAIL || "cshen@example.com"
  const adminPwd = process.env.ADMIN_DEFAULT_PASSWORD || "wygmmlhhhh8"
  const hash = await bcrypt.hash(adminPwd, 10)
  await query(
    `INSERT INTO auth_users (id, email, name, role, password_hash) VALUES ($1, $2, $3, $4, $5)`,
    [Math.random().toString(36).slice(2, 11), adminEmail, adminName, "admin", hash],
  )

  // Seed extra users from env (JSON array of { name, email, password, role? })
  try {
    if (process.env.SEED_EXTRA_USERS) {
      const extra: Array<{ name: string; email: string; password: string; role?: "admin" | "user" }> = JSON.parse(
        process.env.SEED_EXTRA_USERS,
      )
      for (const e of extra) {
        if (!e?.email || !e?.name || !e?.password) continue
        const h = await bcrypt.hash(e.password, 10)
        await query(
          `INSERT INTO auth_users (id, email, name, role, password_hash)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (email) DO NOTHING`,
          [Math.random().toString(36).slice(2, 11), e.email, e.name, e.role ?? "user", h],
        )
      }
    }
  } catch {}
}

function toPublicUser(row: DbRow): Omit<StoredUser, "passwordHash"> {
  const user = rowToUser({ ...row, password_hash: row.password_hash || "" })
  const { passwordHash: _passwordHash, ...rest } = user
  return rest
}

async function ensureUserApiKey(row: DbRow): Promise<DbRow> {
  if (row.api_key) return row
  for (let i = 0; i < 5; i++) {
    const key = generateFundDataApiKey()
    try {
      await query(`UPDATE auth_users SET api_key = $1 WHERE id = $2 AND api_key IS NULL`, [key, row.id])
      const again = await query<DbRow>(
        `SELECT id, email, name, role, permissions, api_key, mom_api_key, avatar_updated_at FROM auth_users WHERE id = $1`,
        [row.id],
      )
      if (again[0]?.api_key) return again[0]
    } catch {
      // unique collision, retry
    }
  }
  const again = await query<DbRow>(
    `SELECT id, email, name, role, permissions, api_key, mom_api_key, avatar_updated_at FROM auth_users WHERE id = $1`,
    [row.id],
  )
  return again[0] ?? row
}

export async function listUsers(): Promise<Omit<StoredUser, "passwordHash">[]> {
  await ensureTable()
  const rows = await query<DbRow>(`SELECT id, email, name, role, permissions, avatar_updated_at FROM auth_users ORDER BY created_at`)
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    name: r.name,
    role: r.role,
    permissions: parsePermissions(r.permissions),
    avatar_url: publicAvatarUrl(r.id, r.avatar_updated_at),
  }))
}

export async function getRequestUser(req: Request): Promise<Omit<StoredUser, "passwordHash"> | null> {
  const userId = String(req.headers.get("x-market-user-id") || "").trim()
  return userId ? getUserById(userId) : null
}

export async function getUserById(id: string): Promise<Omit<StoredUser, "passwordHash"> | null> {
  if (!id) return null
  await ensureTable()
  const rows = await query<DbRow>(
    `SELECT id, email, name, role, permissions, api_key, mom_api_key, avatar_updated_at FROM auth_users WHERE id = $1`,
    [id],
  )
  if (rows.length === 0) return null
  return toPublicUser(await ensureUserApiKey(rows[0]))
}

export async function getUserByApiKey(apiKey: string): Promise<Omit<StoredUser, "passwordHash"> | null> {
  const key = apiKey.trim()
  if (!key) return null
  await ensureTable()
  const rows = await query<DbRow>(
    `SELECT id, email, name, role, permissions, api_key, avatar_updated_at FROM auth_users WHERE api_key = $1`,
    [key],
  )
  if (rows.length === 0) return null
  return toPublicUser(rows[0])
}

export async function rotateUserApiKey(id: string): Promise<string> {
  await ensureTable()
  const existing = await query<{ id: string }>(`SELECT id FROM auth_users WHERE id = $1`, [id])
  if (existing.length === 0) throw new Error("用户不存在")
  for (let i = 0; i < 5; i++) {
    const key = generateFundDataApiKey()
    try {
      await query(`UPDATE auth_users SET api_key = $1 WHERE id = $2`, [key, id])
      return key
    } catch {
      // unique collision
    }
  }
  throw new Error("无法生成 API Key")
}

export async function getUserByMomApiKey(apiKey: string): Promise<Omit<StoredUser, "passwordHash"> | null> {
  const key = apiKey.trim()
  if (!key) return null
  await ensureTable()
  const rows = await query<DbRow>(
    `SELECT id, email, name, role, permissions, api_key, mom_api_key, avatar_updated_at FROM auth_users WHERE mom_api_key = $1`,
    [key],
  )
  if (rows.length === 0) return null
  return toPublicUser(rows[0])
}

export async function rotateUserMomApiKey(id: string): Promise<string> {
  await ensureTable()
  const existing = await query<{ id: string }>(`SELECT id FROM auth_users WHERE id = $1`, [id])
  if (existing.length === 0) throw new Error("用户不存在")
  for (let i = 0; i < 5; i++) {
    const key = generateMomDataApiKey()
    try {
      await query(`UPDATE auth_users SET mom_api_key = $1 WHERE id = $2`, [key, id])
      return key
    } catch {
      // unique collision
    }
  }
  throw new Error("无法生成 MOM API Key")
}

export async function getAll(): Promise<StoredUser[]> {
  await ensureTable()
  const rows = await query<DbRow>(
    `SELECT id, email, name, role, password_hash FROM auth_users ORDER BY created_at`,
  )
  return rows.map(rowToUser)
}

export async function addUser(input: { email: string; name: string; password: string; role?: "admin" | "user" }) {
  await ensureTable()
  const role = input.role ?? "user"
  const existing = await query<{ id: string }>(`SELECT id FROM auth_users WHERE email = $1`, [input.email])
  if (existing.length > 0) throw new Error("邮箱已存在")
  const hash = await bcrypt.hash(input.password, 10)
  const id = Math.random().toString(36).slice(2, 11)
  await query(
    `INSERT INTO auth_users (id, email, name, role, password_hash) VALUES ($1, $2, $3, $4, $5)`,
    [id, input.email, input.name, role, hash],
  )
  return { id, email: input.email, name: input.name, role }
}

export async function updateUser(
  id: string,
  updates: Partial<{ email: string; name: string; password: string; role: "admin" | "user"; permissions: PagePermissions }>,
) {
  await ensureTable()
  const rows = await query<DbRow>(
    `SELECT id FROM auth_users WHERE id = $1`,
    [id],
  )
  if (rows.length === 0) throw new Error("用户不存在")

  if ("email" in updates && updates.email) {
    const dup = await query<{ id: string }>(
      `SELECT id FROM auth_users WHERE email = $1 AND id != $2`,
      [updates.email, id],
    )
    if (dup.length > 0) throw new Error("邮箱已存在")
    await query(`UPDATE auth_users SET email = $1 WHERE id = $2`, [updates.email, id])
  }
  if ("name" in updates && updates.name) {
    await query(`UPDATE auth_users SET name = $1 WHERE id = $2`, [updates.name, id])
  }
  if ("role" in updates && updates.role) {
    await query(`UPDATE auth_users SET role = $1 WHERE id = $2`, [updates.role, id])
  }
  if ("password" in updates && updates.password) {
    const hash = await bcrypt.hash(updates.password, 10)
    await query(`UPDATE auth_users SET password_hash = $1 WHERE id = $2`, [hash, id])
  }
  if ("permissions" in updates && updates.permissions !== undefined) {
    await query(`UPDATE auth_users SET permissions = $1 WHERE id = $2`, [JSON.stringify(updates.permissions), id])
  }

  const roleRow = await query<{ role: string }>(`SELECT role FROM auth_users WHERE id = $1`, [id])
  const savedPerms = "permissions" in updates ? updates.permissions : undefined
  if (roleRow[0]?.role !== "admin" && savedPerms && savedPerms.momDataApi !== true) {
    await query(`UPDATE auth_users SET mom_api_key = NULL WHERE id = $1`, [id])
  }

  const updated = await query<DbRow>(`SELECT id, email, name, role, permissions, api_key, mom_api_key, avatar_updated_at FROM auth_users WHERE id = $1`, [id])
  const r = updated[0]
  return toPublicUser(r)
}

export async function userHasAvatar(id: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return false
  await ensureTable()
  const rows = await query<{ avatar_updated_at: string | Date | null }>(
    `SELECT avatar_updated_at FROM auth_users WHERE id = $1`,
    [id],
  )
  return rows.length > 0 && rows[0].avatar_updated_at != null
}

export async function setUserAvatar(id: string, bytes: Buffer) {
  await ensureTable()
  const existing = await query<{ id: string }>(`SELECT id FROM auth_users WHERE id = $1`, [id])
  if (existing.length === 0) throw new Error("用户不存在")
  await writeAvatarFile(id, bytes)
  await query(`UPDATE auth_users SET avatar_updated_at = NOW() WHERE id = $1`, [id])
  const user = await getUserById(id)
  if (!user) throw new Error("用户不存在")
  return user
}

export async function clearUserAvatar(id: string) {
  await ensureTable()
  const existing = await query<{ id: string }>(`SELECT id FROM auth_users WHERE id = $1`, [id])
  if (existing.length === 0) throw new Error("用户不存在")
  await removeAvatarFiles(id)
  await query(`UPDATE auth_users SET avatar_updated_at = NULL WHERE id = $1`, [id])
  const user = await getUserById(id)
  if (!user) throw new Error("用户不存在")
  return user
}

export async function deleteUser(id: string) {
  await ensureTable()
  await removeAvatarFiles(id)
  await query(`DELETE FROM auth_users WHERE id = $1`, [id])
}

export async function verifyLogin(identifier: string, password: string) {
  await ensureTable()
  const rows = await query<DbRow>(
    `SELECT id, email, name, role, permissions, password_hash, api_key, mom_api_key, avatar_updated_at FROM auth_users WHERE email = $1 OR name = $1`,
    [identifier],
  )
  if (rows.length === 0) return null
  const user = rowToUser(rows[0])
  const ok = await bcrypt.compare(password, user.passwordHash)
  if (!ok) return null
  const withKey = await ensureUserApiKey(rows[0])
  const { passwordHash: _ph, ...rest } = rowToUser({ ...rows[0], ...withKey, password_hash: rows[0].password_hash })
  return rest
}
