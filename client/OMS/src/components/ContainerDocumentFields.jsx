import {
  CONTAINER_DOCUMENT_ACCEPT,
  CONTAINER_DOCUMENT_FIELDS,
} from "../utils/containerDocuments";

export default function ContainerDocumentFields({ idPrefix, onChange, disabled }) {
  return (
    <div className="row g-2">
      {CONTAINER_DOCUMENT_FIELDS.map(({ key, label }) => {
        const id = `${idPrefix}-${key}`;
        return (
          <div className="col-sm-6" key={key}>
            <label htmlFor={id} className="form-label">{label} File (Optional)</label>
            <input
              type="file"
              id={id}
              className="form-control"
              aria-describedby={`${idPrefix}-document-formats`}
              accept={CONTAINER_DOCUMENT_ACCEPT}
              disabled={disabled}
              onChange={(event) => onChange(key, event.target.files[0] || null)}
            />
          </div>
        );
      })}
      <div className="col-12 form-text" id={`${idPrefix}-document-formats`}>
        PDF, XLS, XLSX, ODS, or CSV. Up to 10 MB per file.
      </div>
    </div>
  );
}
