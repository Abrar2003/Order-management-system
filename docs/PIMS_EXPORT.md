# PIMS export

In Product Database, select **Export PIMS** to download an `.xlsx` with one row
per matching Table, Cabinet, or Chairs and Lounge Chairs product. The export uses the current search, brand, vendor,
type, subtype, status and completion filters across all pages. Product Database
export permissions and data access restrictions apply.

The `PIMS`, `Cabinets`, and `Chairs and Lounge Chairs` sheets use their own
column layouts. The chair sheet includes its 21 headings in the all-types
export even when no chair records match.

The chair sheet reads the chair template's saved fields in the supplied order.
Empty Article Number and Article Name fields use the item code and description.
Colors and materials export as comma-separated lists. Colli, Package Size, and
Weight Colli use the values entered in the chair template.

## Tables and Cabinets

| PIMS field | OMS source |
| --- | --- |
| Article number | Item code, preserved as text |
| Article name | Item description |
| Season | Basic Info → Season |
| Color and Material | Comma-separated values from enabled components. Material uses the selected wood, stone or metal type. Color uses the component's Color Name when enabled. Older records can still use their saved legacy fields. |
| Finish | Saved finish when present, otherwise treatment and enabled component finishes |
| Maintenance | Maintenance → Maintenance |
| Carrying capacity | Storage → Carrying Capacity, exported in kg on the Cabinets sheet |
| Height up until bottom of tabletop | The Table clearance field in Sizes, previously called Leg Clearance From Floor. Older PIMS underside height is used if the clearance is blank. |
| Cabinet nett weight and dimensions | Existing item net weight and measurements. Depth uses the stored length. |
| Package size and weight | Existing box dimensions in `L x W x H` format and box gross weight |

Numbered box remarks keep their colli slots when an earlier box is missing.
When no boxes are numbered, their saved order supplies the three slots. Size
values use the stored units (cm and kg). Leg distance is exported for Dining Tables.

`npm run update:product-type-pims-fields` from `backend` adds the editable
fields to existing active Table and Cabinet templates. The deploy script runs
it before the legacy Table PIMS group cleanup.
