#!/usr/bin/env python3
"""构造 generate-backend-guide 的验收夹具 PRD（`fixtures/mini-project/prd.docx`）。

夹具事实（与设计 §19.2 一致，可重复执行、每次覆盖同名产物）：

- 一级标题：`1 项目概述`、`2 设备管理`、`3 系统字典`；
- 设备管理：列表查询（设备编码/名称/类型/区域/状态/部门）、新增、编辑（含停用/启用）、删除；
  状态字典 `device_status`（0 正常 / 1 停用）只定义一次；状态变更写入 `smart_park_device_log`；
  按部门隔离；页码默认 10、上限 100；错误码与幂等约定写明；
- 系统字典：字典类型分页、按类型查字典数据；权限点 `system:dict:list`；
- 一张 1×1 PNG 图片、一张含合并单元格的字段表、页眉/页脚中文文本。

只依赖 ``python-docx``；不联网、不读密钥、不连接数据库。
"""

from __future__ import annotations

import base64
from io import BytesIO
from pathlib import Path

from docx import Document
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.shared import Inches, Pt

#: 1×1 透明 PNG，用作 PRD 里的架构示意图占位
PNG_1x1 = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII="
)

OUTPUT = Path(__file__).resolve().parent / "prd.docx"


def _bullets(document: Document, lines) -> None:
    for line in lines:
        document.add_paragraph(line, style="List Bullet")


def _table(document: Document, header, rows) -> None:
    table = document.add_table(rows=1, cols=len(header))
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    for index, text in enumerate(header):
        table.rows[0].cells[index].text = text
    for row in rows:
        cells = table.add_row().cells
        for index, text in enumerate(row):
            cells[index].text = text


def _merged_info_table(document: Document) -> None:
    """含合并单元格的文档信息表：首行跨列合并，末行纵向合并两行。"""
    table = document.add_table(rows=4, cols=4)
    table.style = "Table Grid"
    merged_header = table.cell(0, 0).merge(table.cell(0, 3))
    merged_header.text = "文档信息"
    merged_header.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
    table.cell(1, 0).text = "项目名称"
    table.cell(1, 1).text = "智慧园区设备与字典子系统"
    table.cell(1, 2).text = "版本"
    table.cell(1, 3).text = "v1.0"
    table.cell(2, 0).text = "适用范围"
    table.cell(2, 1).text = "设备管理、系统字典两个模块"
    table.cell(2, 2).text = "数据隔离"
    merged_scope = table.cell(2, 3).merge(table.cell(3, 3))
    merged_scope.text = "按部门隔离（dept_id）"


def build() -> Path:
    document = Document()
    style = document.styles["Normal"]
    style.font.name = "PingFang SC"
    style.font.size = Pt(10.5)

    header = document.sections[0].header.paragraphs[0]
    header.text = "智慧园区设备与字典子系统"
    header.alignment = WD_ALIGN_PARAGRAPH.CENTER
    footer = document.sections[0].footer.paragraphs[0]
    footer.text = "内部资料 · 后端实现依据"
    footer.alignment = WD_ALIGN_PARAGRAPH.CENTER

    # ---------------------------------------------------------------- 1 项目概述
    document.add_heading("1 项目概述", level=1)
    document.add_paragraph(
        "本系统面向园区运维人员，提供设备管理与系统字典两类能力。设备管理负责园区设备的"
        "登记、查询、编辑、删除与启停；系统字典提供字典类型与字典数据的查询能力，供各模块的"
        "下拉选项统一取值。"
    )
    _merged_info_table(document)

    document.add_heading("1.1 架构示意", level=2)
    document.add_paragraph("系统由设备管理、系统字典两个后端模块组成，共享用户、部门与平台字典表。")
    document.add_picture(BytesIO(PNG_1x1), width=Inches(3.2))

    document.add_heading("1.2 通用约定", level=2)
    _bullets(
        document,
        [
            "分页：分页接口统一使用 pageNum / pageSize 两个参数，pageNum 默认 1、pageSize 默认 10，"
            "单页最多 100 条；超过 100 按 100 返回。",
            "响应包装：分页返回 PageResult，非分页返回 AjaxResult。",
            "错误码：必填校验失败返回 400，提示「设备编码、设备名称不能为空」；越权或未登录返回 403，"
            "提示「没有权限，请联系管理员授权」；业务失败返回 500，提示「操作失败」或具体原因。",
            "幂等：新增设备以设备编码唯一（重复提交返回 500「设备编码已存在，请检查后重试」）；"
            "编辑设备以主键 id 定位同一记录（重复提交只更新同一条）；删除设备无幂等令牌，"
            "重复删除返回 500「设备不存在或已被删除」。",
            "鉴权：设备管理接口未纳入 sys_menu 种子（项目没有 system:device:* 权限点），"
            "沿用 DeviceController 的既有裁定，只挂 @RequiresLogin 登录门；系统字典接口使用 "
            "sys_menu 已种子的权限点 system:dict:list。",
            "数据隔离：设备按部门隔离；列表查询叠加 @DataScope(deptAlias = \"d\")（联表别名），"
            "详情、编辑、删除叠加 @DataScope(deptAlias = \"smart_park_device\")（表名限定），"
            "新增不叠加 @DataScope；越权与记录不存在返回同一条业务提示。",
            "逻辑删除：del_flag 取 0（正常）/ 2（删除）；手写 SQL 必须自行过滤 del_flag = '0'。",
            "审计：create_by / create_time / update_by / update_time 由 MyMetaObjectHandler 自动填充。",
        ],
    )

    # ---------------------------------------------------------------- 2 设备管理
    document.add_heading("2 设备管理", level=1)
    document.add_heading("2.1 页面与操作", level=2)
    _bullets(
        document,
        [
            "园区设备列表页：查询（按设备编码、名称、类型、区域、状态、部门过滤）、重置（前端本地"
            "清空查询条件，无独立后端接口）、新增、编辑、删除、停用、启用。",
            "设备新增/编辑弹窗：填写设备编码、设备名称、设备类型、区域、状态、归属部门。",
            "设备详情弹窗：查看单台设备详情。",
            "停用与启用不单独设接口：两者都通过编辑设备接口修改 status 字段完成。",
        ],
    )

    document.add_heading("2.2 字段说明", level=2)
    _table(
        document,
        ["字段", "类型", "必填", "说明"],
        [
            ["设备编码", "文本", "是", "全项目唯一，最长 64 字符"],
            ["设备名称", "文本", "是", "最长 100 字符"],
            ["设备类型", "文本", "否", "自由录入，不设枚举"],
            ["区域ID", "数字", "否", "关联园区区域"],
            ["状态", "文本", "否", "字典 device_status：0 正常、1 停用，默认 0"],
            ["归属部门", "数字", "否", "数据隔离字段，落 dept_id"],
        ],
    )

    document.add_heading("2.3 业务规则", level=2)
    _bullets(
        document,
        [
            "设备编码唯一：新增或编辑时重复即失败，提示「设备编码已存在，请检查后重试」。",
            "设备名称与设备编码必填，缺失时返回 400，提示「设备编码、设备名称不能为空」。",
            "状态字典 device_status 只定义一次：0 正常、1 停用。",
            "状态变更必须留痕：状态发生变更时，把设备ID、原状态、新状态、操作人、操作时间写入"
            " smart_park_device_log；同时记录设备归属部门，便于按部门审计。",
            "状态迁移只有两条：停用 0→1；启用 1→0。除这两条外的状态取值一律按非法状态拒绝，"
            "提示「状态只能为 0 正常 或 1 停用」。",
            "设备表与状态变更流水表必须同事务写入：DeviceServiceImpl#saveDevice 上使用 "
            "@Transactional(rollbackFor = Exception.class)，任一步失败整体回滚。",
            "删除设备为逻辑删除：写 del_flag = '2'，列表与详情不再返回该记录。",
            "归属部门只在新增时写入：编辑接口忽略 deptId，避免改部门等于改数据权限归属。",
            "列表与详情按部门隔离：只返回当前登录用户数据范围内的设备，越权访问返回 403"
            "「没有权限，请联系管理员授权」。",
            "状态字段的取值来自本模块的状态字典 device_status，前端通过系统字典模块的"
            "「按类型查询字典数据」接口获取，设备模块不重复实现字典接口。",
        ],
    )

    # ---------------------------------------------------------------- 3 系统字典
    document.add_heading("3 系统字典", level=1)
    document.add_heading("3.1 页面与操作", level=2)
    _bullets(
        document,
        [
            "字典类型列表页：查询（按字典名称、字典类型过滤），分页展示平台字典类型。",
            "字典数据下拉：按字典类型查询字典数据，供各业务模块的下拉选项使用。",
        ],
    )

    document.add_heading("3.2 字段说明", level=2)
    _table(
        document,
        ["字段", "类型", "必填", "说明"],
        [
            ["字典名称", "文本", "否", "查询条件，模糊匹配"],
            ["字典类型", "文本", "否", "查询条件，精确匹配"],
            ["字典标签", "文本", "是", "字典数据展示名"],
            ["字典键值", "文本", "是", "字典数据取值"],
            ["字典排序", "数字", "否", "升序展示"],
        ],
    )

    document.add_heading("3.3 业务规则", level=2)
    _bullets(
        document,
        [
            "字典类型与字典数据直接复用平台已有表 sys_dict_type、sys_dict_data，不新建表、不改表结构。",
            "字典接口使用 sys_menu 已种子的权限点 system:dict:list；无权限角色返回 403"
            "「没有权限，请联系管理员授权」。",
            "字典类型列表分页：pageNum 默认 1、pageSize 默认 10、单页最多 100 条。",
            "跨模块依赖：设备管理模块通过本模块的字典查询接口读取 device_status，"
            "设备模块不重复实现字典接口，也不重复插入字典种子。",
        ],
    )

    document.add_heading("4 非功能要求", level=1)
    _bullets(
        document,
        [
            "所有查询禁止 N+1：设备列表一次联表查询完成，字典数据按类型一次查出。",
            "单页最多 100 条，导出能力本期不做。",
            "接口失败必须返回可直接展示的中文提示，不返回堆栈。",
        ],
    )

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    document.save(OUTPUT)
    return OUTPUT


def main() -> int:
    path = build()
    print(f"fixture: {path.name} ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
