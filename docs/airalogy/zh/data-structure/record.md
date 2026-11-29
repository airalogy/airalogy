# 基于Airalogy Protocol记录获得的科研数据的数据结构

基于Airalogy Protocol记录获得的一条科研记录被称为一条Airalogy Record。

## General Structure

以下是 v1 导出示例。元数据保留历史 `lab_id` 字段和 `airalogy.id.lab.…` 协议引用。界面显示的 `airalogy.id.org.…` 指向同一协议版本。

An Airalogy Record is a JSON object that contains the metadata and data of a research record. The general structure of an Airalogy Record is as follows:

```json
{
    "format": "airalogy.record",
    "schema_version": 1,
    "airalogy_record_id": "airalogy.id.record.xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.v.2", // 如果为本地Protocol记录的Record，由于不存在全局唯一的Airalogy Record ID概念，因此该字段可以留空（null），当本地数据同步到Airalogy平台时，如果UUID发生碰撞，则会自动生成一个新的UUID来替换原有的UUID（下面的`record_id`字段也会相应地更新）。如果是基于一个Airalogy Protocol记录的Record，则该字段为该Record在Airalogy平台中的全局唯一ID
    "record_id": "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx", // 一个UUID
    "record_version": 2, // 该Record的版本号，即第几次更新。首次提交时，此值为1；当用户更新Record时，此值递增
    "metadata": {
        // metadata of the Record
    },
    "data": {
        // data of the Record
    }
}
```

关于Airalogy Record / Airalogy Protocol的ID设计说明，请参考[Airalogy ID](id.md)。

Record v1 的公共 JSON Schema 位于 `schemas/aira/record.v1.schema.json`。

## Metadata

元数据包括：

```json
{
    "airalogy_protocol_id": "airalogy.id.lab.lab_demo.project.project_demo.protocol.protocol_demo.v.0.0.1", // 若为本地Protocol记录的Record，由于不存在全局唯一的Airalogy Protocol ID概念，因此该字段可以留空（null）
    "protocol_id": "protocol_demo",
    "protocol_version": "0.0.1",
    "record_num": 1,

    // 下面字段用于标识该Record所基于的Airalogy Platform中的Airalogy Protocol来源
    "lab_id": "lab_demo", // 如果是基于一个本地Protocol记录的Record，由于没有Lab的概念，因此该字段可以留空
    "project_id": "project_demo", // 如果是基于一个本地Protocol记录的Record，由于没有Project的概念，因此该字段可以留空

    // 下面4个字段用于标识该Record的版本信息
    "record_current_version_submission_time": "2024-01-02T00:00:00+08:00", // 该Record当前版本的提交时间
    "record_current_version_submission_user_id": "user_demo_2", // 该Record当前版本的提交用户ID
    "record_initial_version_submission_time": "2024-01-01T00:00:00+08:00", // 该Record初始版本的提交时间
    "record_initial_version_submission_user_id": "user_demo_1", // 该Record初始版本的提交用户ID
    
    // 用于校验Record数据的hash值，确保数据的完整性。这里我们使用SHA-1算法，但实际上可以使用任意hash算法，如SHA-256等。在当前的Airalogy系统中，我们使用SHA-1算法的原因在于相比于SHA-256，SHA-1的计算速度更快，更适合用于大量数据的hash计算。
    "sha1": "c486349125db2a468172a4449b9e309b0c756c59"
}
```

## Data

在Airalogy框架下，基于每个Airalogy Protocol记录Record，其本质上是在记录此Protocol下的每种模板下的内嵌值（即各Airalogy Fields的值）。因此，我们可以将Record视为一个具有嵌套结构的数据。

为了实现不同Airalogy Protocol下Record数据的通用储存，Record以JSON格式进行储存，其一般性结构如下（注：这里的数据结构不包含Record的元数据，只包含Record的data fields相关数据）：

```jsonc
{
    "template_name_1": {
        // data for template_name_1
    },

    "template_name_2": {
        // data for template_name_2
    }

    // ...
}
```

在此json的1级键值对中，每个键值对的键总是一个模板名，其名和AIMD模板中的`<template_name>`相对应。而每个键值对的值则通常是一个JSON对象。该对象的数据结构根据不同模板的定义而异。

下述不同模板的数据结构：

### Variable (`var`)

```jsonc
{
    "var": { // template_name = "var"

        // Var的值可以为任何JSON支持的数据类型
        // 该object将根据VarModel的定义进行校验约束，凡是能够保存进入数据库的数据，都是VarModel校验通过的数据

        "var_id_1": "value_1", // string
        "var_id_2": 1, // integer
        "var_id_3": 1.1, // float
        "var_id_4": true, // boolean
        "var_id_5": null, // null

        // Here are some complex data types
        "var_id_7": {
            // object value
        },
        "var_id_6": [
            // array value
        ],

        "datetime": "2024-01-01T00:00:00+08:00",
        "img_airalogy_id": "airalogy.id.file.xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.png",
        "record_airalogy_id": "airalogy.id.record.yyyyyyyy-yyyy-yyyy-yyyy-yyyyyyyyyyyy.v.1"
        // ...
    }
}
```

### Quiz (`quiz`)

```jsonc
{
    "quiz": { // template_name = "quiz"

        // quiz 的值以题目 id 为键。
        // 该 object 根据 quiz 题目定义规则（choice/true_false/scale/blank/open）校验。

        "quiz_choice_single_1": "A", // 单选题：选项key
        "quiz_choice_multiple_1": ["A", "C"], // 多选题：选项key列表
        "quiz_true_false_1": false, // 判断题：布尔值
        "quiz_true_false_with_followups_1": { // 含选项补充字段的判断题
            "selected": true, // 布尔值
            "followups": {
                "true": { // followups 使用字符串选项键 "true" / "false"
                    "color": "白色"
                }
            }
        },
        "quiz_choice_with_followups_1": { // 含选项补充字段的选择题
            "selected": "A", // 单选题为选项key；多选题为选项key列表
            "followups": {
                "A": { // 只保存已选中选项对应的补充字段
                    "temperature_c": 4,
                    "duration_hours": 2.5
                }
            }
        },
        "quiz_scale_1": { // 量表题：item_key -> 选中的 option key
            "s1": "not_at_all",
            "s2": "more_than_half_the_days"
        },
        "quiz_blank_1": { // 填空题：blank_key -> 用户填写内容
            "b1": "21%"
        },
        "quiz_open_1": "Because both temperature and pressure affect this phenomenon." // 问答题：字符串
    }
}
```

说明：

- `data.quiz` 只保存原始作答
- 如果启用了自动评分，建议把 `earned_score`、`status`、`feedback` 等结果保存在独立的 grade report 中，而不是写回 `data.quiz`
- 这里的 grade report 通常是独立的 JSON 结构，不一定必须是单独文件；它也可以作为同一次 API 返回中的 `grade_report` 字段，或数据库中的关联评分记录

示例：

```jsonc
{
    "data": {
        "quiz": {
            "quiz_choice_single_1": "A"
        }
    },
    "grade_report": {
        "quiz": {
            "quiz_choice_single_1": {
                "earned_score": 5,
                "max_score": 5,
                "status": "correct"
            }
        },
        "summary": {
            "total_earned_score": 5,
            "total_max_score": 5,
            "review_required_count": 0
        }
    }
}
```

### Step (`step`)

```jsonc
{
    "step": { // template_name = "step"

        "step_id_1": {
            "annotation": "", // step的初始化注释值总是为空字符串。如果用户没有在前端step注释框中输入任何内容，则此值仍然为""
            "checked": null // 当AIMD中未启用`check`时，此字段为null
        },

        "step_id_2": {
            "annotation": "annotation_2", // 当有step过程注释时，此值为用户输入的注释内容。
            "checked": null 
        },

        "step_id_3": {
            "annotation": "",
            "checked": false // 如果用户在AIMD中定义step时启用了`check`参数，则此值默认为false
        },

        "step_id_4": {
            "annotation": "",
            "checked": true // 如果用户在AIMD中定义Step时启用了`check`参数，并确实在前端的step检查框中打勾了，则此值为true
        },

        // ...

    }
}
```

### Checkpoint (`check`)

```jsonc
{
    "check": { // template_name = "check"

        "check_id_1": {
            "checked": false, // 默认值为false。注意check的目的就是check，因此其校验默认为bool类型，而不可能为null
            "annotation": "" // 默认值为""
        },

        "check_id_2": {
            "checked": false,
            "annotation": "annotation_2" // 在用户校验某些check时可能出现校验不通过的情况，此时用户可以在此字段中注释校验不通过的原因。
        },
        "check_id_3": {
            "checked": true, // 当用户在前端的check检查框中打勾时，此值为true
            "annotation": ""
        },
        "check_id_4": {
            "checked": true,
            "annotation": "annotation_4" // 当然，即使校验通过，用户也可以在此字段中添加注释
        }

        // ...
    }
}
```

## Example

当用户试图下载一条Record时，Airalogy平台将返回一个JSON对象，其结构如下：

```json
{
    "airalogy_record_id": "airalogy.id.record.01234567-0123-0123-0123-0123456789ab.v.2",
    "record_id": "01234567-0123-0123-0123-0123456789ab",
    "record_version": 2,
    "metadata": {
        "airalogy_protocol_id": "airalogy.id.lab.lab_demo.project.project_demo.protocol.protocol_demo.v.0.0.1",
        "lab_id": "lab_demo",
        "project_id": "project_demo",
        "protocol_id": "protocol_demo",
        "protocol_version": "0.0.1",
        "record_num": 1,
        "record_current_version_submission_time": "2024-01-02T00:00:00+08:00",
        "record_current_version_submission_user_id": "user_demo_2",
        "record_initial_version_submission_time": "2024-01-01T00:00:00+08:00",
        "record_initial_version_submission_user_id": "user_demo_1",
        "sha1": "c486349125db2a468172a4449b9e309b0c756c59"
    },
    "data": {
        "var": {
            "solvent_name": "H2O",
            "solvent_volume": 1.0
        },
        "quiz": {
            "quiz_choice_single_1": "A",
            "quiz_blank_1": {
                "b1": "21%"
            }
        },
        "step": {
            "select_solvent": {
                "annotation": "",
                "checked": null
            }
        },
        "check": {
            "check_remaining_volume": {
                "annotation": "",
                "checked": true
            }
        }
    }
}
```

注意：

- 对于含有多模态数据的Record，其JSON中实际上通常储存的是每个模态数据的ID，而不是实际的数据（这防止Record的文件大小过大导致传输困难）。因此，用户在简单下载Record时，得到的JSON是只含有ID的JSON。而当用户需要查看具体的数据时，需要通过ID去数据库中查询具体的数据。如果用户想要下载包含具体数据的Record，需要通过系统的导出功能来实现。
- `sha1`的值通过

  ```py
  from airalogy.record.hash import get_data_sha1
  ```

  函数计算上述Record的`data`字段的SHA-1值得到。
