import Link from "next/link"
import { Activity, BarChart2, FileScan, FileSpreadsheet, FileText, LineChart, Mail, PieChart, Wrench } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"

const toolCards = [
  {
    title: "净值表识别及清洗",
    description: "上传 xlsx/csv 等净值文件，自动识别列名与日期格式，并转换到上传净值模版。",
    href: "/ma/dashboard/tools/nav-cleaner",
    icon: FileSpreadsheet,
    actionLabel: "打开小工具",
  },
  {
    title: "净值图提取",
    description: "拖入净值或收益曲线图，自动还原日期与净值序列，并下载 Excel。",
    href: "/ma/dashboard/tools/nav-chart-extract",
    icon: LineChart,
    actionLabel: "打开小工具",
  },
  {
    title: "自动发邮件",
    description: "为每位投顾配置定时发送任务，每天自动将最新逐日核算单 xlsx 附件发送至指定邮箱，支持多配置管理与手动立即发送。",
    href: "/ma/dashboard/tools/send-email",
    icon: Mail,
    actionLabel: "打开小工具",
  },
  {
    title: "估值分析",
    description: "上传持仓估值表，自动解析持仓结构，生成多头空头分布、行业集中度、策略标签等可视化分析报告。",
    href: "/ma/dashboard/tools/valuation",
    icon: PieChart,
    actionLabel: "打开小工具",
  },
  {
    title: "结算单分析",
    description: "上传交易结算单(盯市)后，自动分析持仓敞口、板块分布、多空结构，并推断可能的交易风格。",
    href: "/ma/dashboard/tools/settlement-analysis",
    icon: FileText,
    actionLabel: "打开小工具",
  },
  {
    title: "估值表分析",
    description: "搜索并选择产品后，上传估值表解析入库，功能与私募基金运维估值表管理一致，支持打开估值表页核对。",
    href: "/ma/dashboard/tools/valuation-table-analysis",
    icon: BarChart2,
    actionLabel: "打开小工具",
  },
  {
    title: "净值归因",
    description: "上传产品净值数据，按多资产大类或期货风格因子做回归分析，生成因子贡献与风险贡献报告。",
    href: "/ma/dashboard/tools/nav-attribution",
    icon: Activity,
    actionLabel: "打开小工具",
  },
  {
    title: "PDF 转 Excel",
    description: "上传基金估值表或业绩 PDF。文字表格直接提取；业绩长图截图用 OCR 识别后导出 Excel。",
    href: "/ma/dashboard/tools/pdf-to-excel",
    icon: FileScan,
    actionLabel: "打开小工具",
  },
]

export default function ToolsPage() {
  return (
    <div className="space-y-6 pt-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">小工具</h1>
        <p className="mt-2 text-muted-foreground">数据处理与辅助分析工具集合。</p>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {toolCards.map((tool) => {
          const Icon = tool.icon

          return (
            <Card key={tool.title} className="border-border/60">
              <CardHeader className="space-y-4">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg border bg-muted/40">
                  <Icon className="h-5 w-5" />
                </div>
                <div>
                  <CardTitle>{tool.title}</CardTitle>
                  <CardDescription className="mt-2">{tool.description}</CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                <Button asChild className="w-full justify-between">
                  <Link href={tool.href}>
                    {tool.actionLabel}
                    <Wrench className="h-4 w-4" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
          )
        })}
      </div>
    </div>
  )
}