"use client"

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
  /** 勾选后：可进投资池（投资概览、在管产品、FOF底层、MOM底层、资料列表、穿透合规） */
  pfInvestmentPool?: boolean
  /** 勾选后：运维团队数据「盘手管理」，关联产品与 MOM 账户 */
  pfTraderManage?: boolean
  /** 勾选后：产品页「账户对比」可切换对比账户 */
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

export interface User {
  id: string
  email: string
  name: string
  role?: "admin" | "user"
  permissions?: PagePermissions
  /** Fund-data HTTP / MCP key. Shown in 用户中心; send as x-api-key. */
  api_key?: string | null
  /** MOM数据API key. Separate from api_key. Shown only on the MOM数据API page. */
  mom_api_key?: string | null
  /** Cropped profile image. Null when the account has no avatar. */
  avatar_url?: string | null
}

async function jsonFetch<T>(input: RequestInfo, init?: RequestInit): Promise<T> {
  const res = await fetch(input, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data?.error || res.statusText)
  return data as T
}

function currentUserId(): string {
  try {
    const user = localStorage.getItem("currentUser")
    return user ? (JSON.parse(user)?.id ?? "") : ""
  } catch {
    return ""
  }
}

export const authService = {
  // Ensure server-side users store is initialized
  init: async (): Promise<void> => {
    try {
      const uid = currentUserId()
      await jsonFetch<{ ok: true; users: User[] }>("/api/admin/users", {
        headers: uid ? { "x-market-user-id": uid } : {},
      })
    } catch {
      // ignore
    }
  },

  listUsers: async (): Promise<User[]> => {
    const uid = currentUserId()
    const data = await jsonFetch<{ ok: true; users: User[] }>("/api/admin/users", {
      headers: uid ? { "x-market-user-id": uid } : {},
    })
    return data.users
  },

  addUser: async (
    email: string,
    password: string,
    name: string,
    role: "admin" | "user" = "user",
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const uid = currentUserId()
      await jsonFetch<{ ok: true; user: User }>("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ email, password, name, role }),
        headers: uid ? { "x-market-user-id": uid } : {},
      })
      return { success: true }
    } catch (e: any) {
      return { success: false, error: e?.message || "添加失败" }
    }
  },

  deleteUser: async (id: string): Promise<{ success: boolean; error?: string }> => {
    try {
      const uid = currentUserId()
      await jsonFetch<{ ok: true }>(`/api/admin/users/${id}`, {
        method: "DELETE",
        headers: uid ? { "x-market-user-id": uid } : {},
      })
      return { success: true }
    } catch (e: any) {
      return { success: false, error: e?.message || "删除失败" }
    }
  },

  updateUser: async (
    id: string,
    updates: Partial<{ email: string; name: string; password: string; role: "admin" | "user" }>,
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const uid = currentUserId()
      await jsonFetch<{ ok: true; user: User }>(`/api/admin/users/${id}`, {
        method: "PUT",
        body: JSON.stringify(updates),
        headers: uid ? { "x-market-user-id": uid } : {},
      })
      return { success: true }
    } catch (e: any) {
      return { success: false, error: e?.message || "更新失败" }
    }
  },
  updatePermissions: async (
    id: string,
    permissions: PagePermissions,
  ): Promise<{ success: boolean; error?: string }> => {
    try {
      const uid = currentUserId()
      await jsonFetch<{ ok: true; user: User }>(`/api/admin/users/${id}`, {
        method: "PUT",
        body: JSON.stringify({ permissions }),
        headers: uid ? { "x-market-user-id": uid } : {},
      })
      return { success: true }
    } catch (e: any) {
      return { success: false, error: e?.message || "更新失败" }
    }
  },

  isAdmin: (): boolean => {
    try {
      const current = JSON.parse(localStorage.getItem("currentUser") || "null")
      if (!current) return false
      return current.role === "admin"
    } catch {
      return false
    }
  },

  login: async (identifier: string, password: string): Promise<User | null> => {
    try {
      const data = await jsonFetch<{ ok: true; user: User }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ identifier, password }),
      })
      localStorage.setItem("currentUser", JSON.stringify(data.user))
      return data.user
    } catch {
      return null
    }
  },

  logout: () => {
    localStorage.removeItem("currentUser")
  },

  getCurrentUser: (): User | null => {
    try {
      const user = localStorage.getItem("currentUser")
      if (!user) return null
      const parsed = JSON.parse(user) as User
      if (!parsed?.id) {
        localStorage.removeItem("currentUser")
        return null
      }
      return parsed
    } catch {
      localStorage.removeItem("currentUser")
      return null
    }
  },

  refreshCurrentUser: async (): Promise<User | null> => {
    const uid = currentUserId()
    if (!uid) return null
    try {
      const data = await jsonFetch<{ ok: true; user: User }>("/api/auth/me", {
        headers: { "x-market-user-id": uid },
      })
      localStorage.setItem("currentUser", JSON.stringify(data.user))
      return data.user
    } catch {
      return authService.getCurrentUser()
    }
  },

  updateProfile: async (
    updates: Partial<{ name: string; password: string; currentPassword: string }>,
  ): Promise<{ success: boolean; user?: User; error?: string }> => {
    try {
      const uid = currentUserId()
      if (!uid) return { success: false, error: "未登录" }
      const data = await jsonFetch<{ ok: true; user: User }>("/api/auth/profile", {
        method: "PUT",
        body: JSON.stringify(updates),
        headers: { "x-market-user-id": uid },
      })
      localStorage.setItem("currentUser", JSON.stringify(data.user))
      return { success: true, user: data.user }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "更新失败"
      return { success: false, error: message }
    }
  },

  uploadAvatar: async (file: Blob): Promise<{ success: boolean; user?: User; error?: string }> => {
    try {
      const uid = currentUserId()
      if (!uid) return { success: false, error: "未登录" }
      const body = new FormData()
      body.append("file", file, "avatar.jpg")
      const res = await fetch("/api/auth/avatar", {
        method: "POST",
        headers: { "x-market-user-id": uid },
        body,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.user) return { success: false, error: data?.error || "上传失败" }
      localStorage.setItem("currentUser", JSON.stringify(data.user))
      return { success: true, user: data.user as User }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "上传失败"
      return { success: false, error: message }
    }
  },

  removeAvatar: async (): Promise<{ success: boolean; user?: User; error?: string }> => {
    try {
      const uid = currentUserId()
      if (!uid) return { success: false, error: "未登录" }
      const res = await fetch("/api/auth/avatar", {
        method: "DELETE",
        headers: { "x-market-user-id": uid },
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || !data?.user) return { success: false, error: data?.error || "移除失败" }
      localStorage.setItem("currentUser", JSON.stringify(data.user))
      return { success: true, user: data.user as User }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "移除失败"
      return { success: false, error: message }
    }
  },

  regenerateApiKey: async (): Promise<{ success: boolean; api_key?: string; error?: string }> => {
    try {
      const uid = currentUserId()
      if (!uid) return { success: false, error: "未登录" }
      const data = await jsonFetch<{ ok: true; api_key: string; user: User }>("/api/auth/api-key", {
        method: "POST",
        headers: { "x-market-user-id": uid },
      })
      const current = authService.getCurrentUser()
      if (current) {
        localStorage.setItem("currentUser", JSON.stringify({ ...current, api_key: data.api_key }))
      }
      return { success: true, api_key: data.api_key }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "生成失败"
      return { success: false, error: message }
    }
  },

  regenerateMomApiKey: async (): Promise<{ success: boolean; mom_api_key?: string; error?: string }> => {
    try {
      const uid = currentUserId()
      if (!uid) return { success: false, error: "未登录" }
      const data = await jsonFetch<{ ok: true; mom_api_key: string; user: User }>("/api/auth/mom-api-key", {
        method: "POST",
        headers: { "x-market-user-id": uid },
      })
      const current = authService.getCurrentUser()
      if (current) {
        localStorage.setItem("currentUser", JSON.stringify({ ...current, mom_api_key: data.mom_api_key }))
      }
      return { success: true, mom_api_key: data.mom_api_key }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : "生成失败"
      return { success: false, error: message }
    }
  },
}
