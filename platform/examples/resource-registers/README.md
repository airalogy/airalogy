# 用配置增加一种项目台账

[画廊示例](../../../kernel/examples/resource-registers/gallery/plugin.manifest.json)只依赖通用台账服务。它声明展厅和藏品两种资源，可以在没有地点、设备、库存、物流和地图插件的环境里使用。示例放在 `kernel/examples` 下，日常启动不会向实验室添加画廊菜单。

## 试用

在完成构建的 `platform/` 目录，可用以下命令启动一个独立的本地实例。插件目录变量会替换默认搜索路径，因此要同时列出内置目录和示例目录。

```sh
demo_dir="$(mktemp -d)"
AIRALOGY_DATA_DIR="$demo_dir" \
AIRALOGY_DATABASE_URL="sqlite:///$demo_dir/airalogy2.db" \
AIRALOGY_PLUGIN_DIRS="$PWD/../kernel/plugins,$PWD/../kernel/examples/resource-registers" \
AIRALOGY_HOST=127.0.0.1 AIRALOGY_PORT=8011 \
bun apps/server/src/main.ts
```

1. 在新实例中建立空白项目，进入「画廊与藏品」，登记一间展厅并填写坐标。
2. 登记一件藏品，选择展厅。启用地图后，藏品会出现在展厅下。
3. 在展厅页点「开幕」。点击变更记录的回看入口，比较开幕前后的展厅状态。
4. 管理员可以预览并发布藏品模板。其他项目能复用名称和馆藏号，各自选择展厅并独立登记借出。发布不会同步预约或保管状态。

## 改成自己的台账

复制示例目录，为插件 `id`、菜单 `slug` 和每个 `kind` 选用唯一且稳定的标识。已写入数据后改显示名请修改 `label` 和中文标签，保留原标识。

- `airalogy.facilities/registers` 的 `fields` 定义字段，`identity` 指定项目内唯一编号。`states` 首项是初始状态，`next` 列出允许的下一步。
- `provides` 和 `accept` 连接两类资源。`parent` 表示归属，`origin` 和 `destination` 表示路线两端。填写 `fallback` 可在没有对应资源时记录文字位置。地图只显示能解析出坐标的位置。
- `share` 只允许发布列出的普通字段及名称。项目内引用、操作备注和实验记录保留在原项目。启停按实验室管理，共用台账服务的插件沿用同一个读写权限域。
- 库存类别可以直接参考[试剂插件](../../../kernel/plugins/reagents/plugin.manifest.json)，通过 `airalogy.inventory/lot-views` 指定类别和菜单，沿用批次及库存流水。

## 对接已有数据

已有独立存储的插件可以向 `airalogy.core/resource-providers` 注册自己的项目查询。查询返回的 `resources` 遵循 [ResourceNode](../../../kernel/packages/spec/src/resources.ts)。同一项目内，`links.target` 对应另一条资源的 `anchors`。多个候选位置同时命中时，地图不会代选。

历史查询通过 `airalogy.core/history-sources` 注册。分别映射实体标识、发生时间、入库时间和当时的状态，使用 `group_field` 指定可选分组。平台按所选时间截取事件，无法还原从未保存的状态。
