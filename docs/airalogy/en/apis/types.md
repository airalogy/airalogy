# Airalogy Types

[See all registered field types, their controls and first versions.](./type-support)

`airalogy` offers a set of built-in data types that the platform understands natively. When you define data fields in an **Airalogy Protocol Model** with these types, the platform can automatically parse them and provide extra features—such as auto-filling values from a user’s profile or rendering specialised UI controls.

Airalogy's official built-ins are now also the first-party entries in a pluggable type registry. That means official types remain stable, while third-party packages can register additional public type tokens without patching Airalogy itself.

See also:

- [`Type Plugins`](/en/apis/type-plugins)

## `UserName`

```python
from airalogy.types import UserName
from pydantic import BaseModel

class VarModel(BaseModel):
    user_name: UserName
```

A field declared as `UserName` is automatically populated with the current user’s login name.

All built-in types add an extra JSON-Schema attribute—`airalogy_type`—to indicate the specific Airalogy type. The schema for the class above is therefore:

```json
{
  "title": "VarModel",
  "type": "object",
  "properties": {
    "user_name": {
      "title": "User Name",
      "type": "string",
      "airalogy_type": "UserName"
    }
  },
  "required": ["user_name"]
}
```

## Current

### `CurrentTime`

```python
from airalogy.types import CurrentTime
from pydantic import BaseModel

class VarModel(BaseModel):
    current_time: CurrentTime
```

`CurrentTime` is automatically filled with the current time in the user’s browser time-zone.

### `CurrentProtocolId`

```python
from airalogy.types import CurrentProtocolId
from pydantic import BaseModel

class VarModel(BaseModel):
    current_protocol_id: CurrentProtocolId
```

A field declared as `CurrentProtocolId` is automatically populated with the Airalogy Protocol ID of the current Protocol.

### `CurrentRecordId`

```python
from airalogy.types import CurrentRecordId
from pydantic import BaseModel

class VarModel(BaseModel):
    current_record_id: CurrentRecordId
```

A field declared as `CurrentRecordId` is automatically populated with the Airalogy Record ID of the current Record.

## `AiralogyMarkdown`

```python
from airalogy.types import AiralogyMarkdown
from pydantic import BaseModel

class VarModel(BaseModel):
    content: AiralogyMarkdown
```

Fields of type `AiralogyMarkdown` render a Markdown field for editing and previewing **Airalogy Markdown**, the platform’s own dialect. In recorder UIs, the field supports source editing and rendered preview; preview uses the AIMD renderer and displays Mermaid diagrams. Using a distinct name avoids confusion with the many Markdown variants and guarantees consistent rendering.

## SnakeStr

```python
from airalogy.types import SnakeStr
from pydantic import BaseModel
class VarModel(BaseModel):
    snake_case_string: SnakeStr
```

A field declared as `SnakeStr` requires the string to follow Python's snake_case naming convention. This type is typically used for string fields that need to adhere to specific naming standards.

## VersionStr

```python
from airalogy.types import VersionStr
from pydantic import BaseModel
class VarModel(BaseModel):
    version: VersionStr
```

A field declared as `VersionStr` requires the string to conform to Semantic Versioning (SemVer) standards, formatted as `x.y.z`, where `x`, `y`, and `z` are non-negative integers. This type is commonly used to represent version numbers.

## ProtocolId

```python
from airalogy.types import ProtocolId
from pydantic import BaseModel
class Model(BaseModel):
    protocol_id: ProtocolId
```

A field declared as `ProtocolId` requires the string to follow the Airalogy Protocol ID format, which is typically used to uniquely identify a Protocol. The format is:

```
airalogy.id.org.{org_id}.project.{project_id}.protocol.{protocol_id}.v.{version}
```

Use `ProtocolId.from_organization(org_id, project_id, protocol_id, version)` for new IDs. `ProtocolId` validates both `.org.` and `.lab.` and preserves the original spelling. Compare `.canonical` to match aliases. The original `ProtocolId.create` continues to generate legacy IDs.

The components `org_id`, `project_id`, and `protocol_id` must conform to the `SnakeStr` format, and `version` must conform to the `VersionStr` format.

## `RecordId`

```python
from airalogy.types import RecordId
from pydantic import BaseModel

class VarModel(BaseModel):
    record_id: RecordId
```

Declaring a field as `RecordId` produces a dropdown that lets the user pick an existing Record; the field is then set to that Record’s string ID.

## `EntityRef`

`EntityRef` stores a reference to an entity that lives in a connector-backed source, such as a plasmid registry, sample inventory, LIMS table, or another Protocol's Records. It is a generic reference container; Airalogy does not hard-code every possible entity class.

```python
from airalogy.types import EntityRef
from pydantic import BaseModel

class VarModel(BaseModel):
    parent_plasmid: EntityRef | None = None
```

The stored value is a JSON object with at least `entity` and `id`:

```json
{
  "entity": "plasmid",
  "source": "lab_plasmid_registry",
  "id": "pUC19",
  "label": "pUC19 cloning vector"
}
```

`source`, `label`, `version`, and `snapshot` are optional. `label` is a display cache, not the authoritative key; UIs should fall back to `id` when it is absent. `snapshot` is an optional JSON object for preserving extra source context.

In AIMD, declare the entity namespace and connector source as field metadata:

```md
Parent plasmid: {{var|parent_plasmid: EntityRef | None, entity="plasmid", source="lab_plasmid_registry"}}
Parent plasmids: {{var|parent_plasmids: list[EntityRef] | None, entity="plasmid", source="lab_plasmid_registry"}}
```

The related connector can be declared with a fenced [`connectors` block](/en/syntax/connectors). Host apps and recorder UIs may use that metadata to provide live search/select controls, while Python/Pydantic still validates the saved reference structure. Backend tools can use `airalogy.connectors.EntitySourceConnector` or `create_entity_source_connectors_from_aimd()` to execute supported `entity_source` descriptors with secrets supplied from `.env` or a deployment secret manager.

## `ResourceRef`

`ResourceRef[T]` is the stable Record-side reference for a resource managed by a host inventory engine. It extends `EntityRef` with optional `lot_id`, `container_id`, exact decimal `quantity`, UCUM-compatible `unit`, `reservation_id`, and `booking_id`. The display `snapshot` remains non-authoritative.

```md
Source: {{var|source: ResourceRef["plasmid"], resource_role="input", quantity_field="amount", container_required=True}}
Amount: {{var|amount: Decimal, ge=0}}
Equipment: {{var|centrifuge: ResourceRef["equipment"], resource_role="equipment", booking_required=True}}
Output: {{var|sample: ResourceRef["sample"], resource_role="output"}}
```

Every `ResourceRef` field declares `resource_role=input|output|reference|equipment`. `quantity_field` must reference a numeric variable; `container_required` and `booking_required` are booleans, and bookings apply only to equipment. Parsers reject invalid references before a Protocol is published.

The Recorder accepts host-injected `resourceResolvers` for resource search, availability, lots, containers, equipment slots, and output preparation. These APIs only prepare Record values. Inventory reservations, consumption, output creation, and Record persistence must be committed by the host in one transaction.

## `FileId*` Types

When a field uses any `FileId*` type, the UI shows an upload button. The uploaded file is stored in Airalogy’s file system and assigned a unique string ID.

```python
from airalogy.types import (
    # Images
    FileIdPNG, FileIdJPG, FileIdSVG, FileIdWEBP, FileIdTIFF,
    # Video
    FileIdMP4,
    # Audio
    FileIdMP3,
    # Documents
    FileIdAIMD, FileIdMD, FileIdTXT,
    FileIdCSV, FileIdJSON,
    FileIdDOCX, FileIdXLSX, FileIdPPTX,
    FileIdPDF,
    FileIdDna  # SnapGene's .dna file type
)
from pydantic import BaseModel

class VarModel(BaseModel):
    png_file_id:  FileIdPNG
    jpg_file_id:  FileIdJPG
    svg_file_id:  FileIdSVG
    webp_file_id: FileIdWEBP
    tiff_file_id: FileIdTIFF
    mp4_file_id:  FileIdMP4
    mp3_file_id:  FileIdMP3
    aimd_file_id: FileIdAIMD
    md_file_id:   FileIdMD
    txt_file_id:  FileIdTXT
    csv_file_id:  FileIdCSV
    json_file_id: FileIdJSON
    docx_file_id: FileIdDOCX
    xlsx_file_id: FileIdXLSX
    pptx_file_id: FileIdPPTX
    pdf_file_id:  FileIdPDF
    dna_file_id:  FileIdDna
```

## `IgnoreStr`

`IgnoreStr` fields accept any string, pass it to the Assigner, **but** store an empty string in the saved Record.
Use this for secrets such as API keys that you need at runtime but do not want persisted.

```python
from airalogy.types import IgnoreStr
from pydantic import BaseModel

class VarModel(BaseModel):
    api_key: IgnoreStr
```

## Code-String Types

### `CodeStr`, `PyStr`, `JsStr`, `TsStr`, `JsonStr`, `TomlStr`, `YamlStr`

```python
from airalogy.types import CodeStr, PyStr, JsStr, TsStr, JsonStr, TomlStr, YamlStr
from pydantic import BaseModel

class VarModel(BaseModel):
    generic_code:   CodeStr
    python_code:     PyStr
    javascript_code: JsStr
    typescript_code: TsStr
    json_str:        JsonStr
    toml_str:        TomlStr
    yaml_str:        YamlStr
```

`CodeStr` renders a plain Monaco code editor for language-agnostic code or structured text, while the language-specific types render editors with syntax highlighting where available. The field value is stored as a plain string.

## `ATCG`

`ATCG` is a built-in type for managing DNA sequences. It only allows strings containing the four letters A, T, C, and G. Any other character will raise a validation error.

```python
from airalogy.types import ATCG
from pydantic import BaseModel

class VarModel(BaseModel):
    dna_seq: ATCG
```

A field declared as `ATCG` will only accept valid DNA sequences. The type also provides a `.complement()` method to get the complementary DNA strand (A<->T, C<->G):

```python
seq = ATCG("ATCG")
print(seq.complement())  # Output: TAGC
```

The JSON-Schema for a model using `ATCG` will include:

```json
{
  "title": "VarModel",
  "type": "object",
  "properties": {
    "dna_seq": {
      "title": "Dna Seq",
      "type": "string",
      "airalogy_type": "ATCG",
      "pattern": "^[ATCG]*$"
    }
  },
  "required": ["dna_seq"]
}
```

## `DNASequence`

`DNASequence` is Airalogy's structured built-in type for editable DNA records. Unlike `ATCG`, which stores only a raw sequence string, `DNASequence` stores:

- an optional human-readable sequence name
- the canonical sequence text
- topology (`linear` / `circular`)
- GenBank-aligned subset annotations

```python
from airalogy.types import DNASequence
from pydantic import BaseModel

class VarModel(BaseModel):
    plasmid: DNASequence
```

The stored value is a JSON object shaped like:

```json
{
  "format": "airalogy_dna_v1",
  "name": "pUC19",
  "sequence": "ATGCGTNNNATGC",
  "topology": "circular",
  "annotations": [
    {
      "id": "feat_lacz",
      "name": "lacZ CDS",
      "type": "CDS",
      "strand": 1,
      "color": "#2563eb",
      "segments": [
        {
          "start": 121,
          "end": 980,
          "partial_start": false,
          "partial_end": false
        }
      ],
      "qualifiers": [
        { "key": "gene", "value": "lacZ" },
        { "key": "product", "value": "beta-galactosidase" },
        { "key": "note", "value": "Reporter CDS" }
      ]
    }
  ]
}
```

This is not a full GenBank flatfile mirror. It is Airalogy's internal canonical edit model that stays close enough for practical import/export:

- feature locations are stored as `segments[]`
- fuzzy or partial edges are tracked with `partial_start` / `partial_end`
- GenBank qualifiers are stored as editable `key` / `value` rows

Use `DNASequence` when the sequence itself should be editable in the UI. Use `FileIdDNA` when you only need to upload or reference a raw SnapGene `.dna` file.

`DNASequence` is the only supported public type name. Use `DNASequence` consistently in AIMD, Python models, and UI-facing documentation.

## Observation Types

`Observation[T]` stores one typed observation together with acquisition timestamps and structured provenance. Use it for values produced by a Collector or entered through an audited manual fallback:

```python
from airalogy.types import Observation
from pydantic import BaseModel


class VarModel(BaseModel):
    temperature: Observation[float] | None = None
    temperature_log: list[Observation[float]] | None = None
```

Collector observations require `source.kind="collector"` plus `connector` and `collector`; manual observations require `source.kind="manual"` plus `collector` and `reason`. `observed_at` and `received_at` must be timezone-aware datetimes.

`ObservationSeriesRef[T]` describes a file-backed observation series and requires at least one stable payload reference: `file_id`, `source_uri`, or `blob_id`. The model is available for schema and Record validation, while file-backed Collector writing is reserved for the next runtime phase. See [Collector Syntax and Runtime](/en/syntax/collectors).

## Blood Type

`BloodType` is a built-in enum type for common ABO and Rh blood group values.

```python
from airalogy.types import BloodType
from pydantic import BaseModel


class SampleModel(BaseModel):
    blood_type: BloodType | None = None
```

The plain ABO values are `"A"`, `"B"`, `"AB"`, and `"O"`. Combined values such as `"A+"` or `"A-"` mean the ABO group is known together with Rh positive or Rh negative status. Standalone `"Rh+"` and `"Rh-"` are also accepted when only the Rh factor is recorded.

In AIMD, use the public type name directly:

```md
Blood type: {{var|blood_type: BloodType | None}}
```

## Chinese Enum Types

`airalogy.types.chinese` bundles several enumerations that match common demographic fields in mainland China scenarios.

```python
from airalogy.types import (
    ChineseEthnicGroup,
    ChineseProvinceLevelRegion,
    ChineseGender,
    ChineseMaritalStatus,
    ChineseEducationLevel,
)
from pydantic import BaseModel


class DemographicModel(BaseModel):
    ethnic_group: ChineseEthnicGroup
    province: ChineseProvinceLevelRegion
    gender: ChineseGender
    marital_status: ChineseMaritalStatus
    education_level: ChineseEducationLevel
```

### `ChineseEthnicGroup`

Enumerates all 56 ethnic groups officially recognised by the State Council (e.g. "汉族", "藏族", "维吾尔族"). Use it when a protocol needs a user’s ethnicity with the legally defined list of options.

### `ChineseProvinceLevelRegion`

Covers every current province-level administrative region—34 in total (23 provinces, 5 autonomous regions, 4 municipalities, and 2 Special Administrative Regions)—so values such as "北京", "广东", "新疆", or "香港" are all available.

### `ChineseGender`

Restricts input to "男" or "女", matching the gender labels commonly used in national resident registries.

### `ChineseMaritalStatus`

Provides the five statuses "未婚", "已婚", "丧偶", "离婚", and "再婚" for forms that need a standard marital-status question.

### `ChineseEducationLevel`

Represents the nine education levels ("无学历", "小学", "初中", "高中", "中专", "大专", "本科", "硕士", "博士") to keep education background data aligned with domestic conventions.
