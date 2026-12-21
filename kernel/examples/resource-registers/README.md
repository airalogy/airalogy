# 用配置增加一种项目台账

[画廊示例](gallery/plugin.manifest.json)只依赖通用台账服务。它声明展厅和藏品两种资源，可以在没有地点、设备、库存、物流和地图插件的环境里使用。示例放在 `examples` 下，日常启动不会向实验室添加画廊菜单。

## 独立验证

在 `kernel/` 目录安装依赖并执行 `pnpm build`，然后运行 `pnpm test:guards`。测试会检查画廊的清单能否在扩展宿主中注册。要实际登记藏品，接入方还需提供 `airalogy.facilities`、存储、用户权限和页面挂载环境。

## 改成自己的台账

复制示例目录，为插件 `id`、菜单 `slug` 和每个 `kind` 选用唯一且稳定的标识。已写入数据后改显示名请修改 `label` 和中文标签，保留原标识。

- `airalogy.facilities/registers` 的 `fields` 定义字段，`identity` 指定项目内唯一编号。`states` 首项是初始状态，`next` 列出允许的下一步。
- `provides` 和 `accept` 连接两类资源。`parent` 表示归属，`origin` 和 `destination` 表示路线两端。填写 `fallback` 可在没有对应资源时记录文字位置。地图只显示能解析出坐标的位置。
- `share` 只允许发布列出的普通字段及名称。项目内引用、操作备注和实验记录保留在原项目。启停按实验室管理，共用台账服务的插件沿用同一个读写权限域。
- 库存类别可以直接参考[试剂插件](../../plugins/reagents/plugin.manifest.json)，通过 `airalogy.inventory/lot-views` 指定类别和菜单，沿用批次及库存流水。

## 对接已有数据

已有独立存储的插件可以向 `airalogy.core/resource-providers` 注册自己的项目查询。查询返回的 `resources` 遵循 [ResourceNode](../../packages/spec/src/resources.ts)。同一项目内，`links.target` 对应另一条资源的 `anchors`。多个候选位置同时命中时，地图不会代选。

历史查询通过 `airalogy.core/history-sources` 注册。分别映射实体标识、发生时间、入库时间和当时的状态，使用 `group_field` 指定可选分组。平台按所选时间截取事件，无法还原从未保存的状态。
