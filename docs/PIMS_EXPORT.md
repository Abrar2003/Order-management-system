# PIMS export

In Product Database, select **Export PIMS** to download an `.xlsx` with one row
per matching Table or Cabinet. The export uses the current search, brand, vendor,
type, subtype, status and completion filters across all pages. Product Database
export permissions and data access restrictions apply.

The `PIMS` sheet uses the Table column layout. The `Cabinets` sheet uses the
Cabinet column layout. A mixed result includes both sheets.

| PIMS field | OMS source |
| --- | --- |
| Article number | Item code, preserved as text |
| Article name | Item description |
| Season | Basic Info → Season |
| Color and Material | Comma-separated values from enabled components. Material uses the selected wood, stone or metal type. Color uses the component's Color Name when enabled. Older records can still use their saved legacy fields. |
| Finish | Saved finish when present, otherwise treatment and enabled component finishes |
| Maintenance | Maintenance → Maintenance |
| Carrying capacity | Storage → Carrying Capacity, exported in kg on the Cabinets sheet |
| Cabinet nett weight and dimensions | Existing item net weight and measurements. Depth uses the stored length. |
| Package size and weight | Existing box dimensions in `L x W x H` format and box gross weight |

Numbered box remarks keep their colli slots when an earlier box is missing.
When no boxes are numbered, their saved order supplies the three slots. Size
values use the stored units (cm and kg). Table underside height and leg distance
are exported for Dining Tables.

`npm run update:product-type-pims-fields` from `backend` adds the editable
fields to existing active Table and Cabinet templates. The deploy script runs
it before the legacy Table PIMS group cleanup.
