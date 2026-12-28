import { useRef } from "react";
import { ContainerDocumentLink } from "./ContainerDocumentLinks";
import { CONTAINER_DOCUMENT_ACCEPT, CONTAINER_DOCUMENT_FIELDS } from "../utils/containerDocuments";

export default function ContainerDocumentUpdateFields({ documents = [], selections, onChange, disabled }) {
  const fileInputs = useRef({});
  const replacement = useRef(null);

  const chooseFile = (field, document = null) => {
    replacement.current = document;
    fileInputs.current[field].click();
  };

  return (
    <div className="row g-3">
      {CONTAINER_DOCUMENT_FIELDS.map(({ key, label }) => {
        const files = documents.filter((document) => `${document.kind}_file` === key);
        const pending = selections[key];
        return (
          <fieldset className="col-sm-6" key={key}>
            <legend className="fs-6 mb-2">{label}</legend>
            <input
              ref={(input) => { fileInputs.current[key] = input; }}
              type="file"
              hidden
              accept={CONTAINER_DOCUMENT_ACCEPT}
              disabled={disabled}
              onChange={(event) => {
                const [file] = event.currentTarget.files;
                if (file) onChange(key, { file, replacement: replacement.current });
                event.currentTarget.value = "";
              }}
            />
            {files.length > 0 && (
              <ul className="list-unstyled mb-2">
                {files.map((document) => (
                  <li key={`${document.id}/${document.version}`} className="d-flex align-items-center gap-2 mb-1">
                    <ContainerDocumentLink document={document} />
                    <button
                      type="button"
                      className="btn btn-sm btn-outline-secondary"
                      aria-label={`Replace ${label.toLowerCase()} ${document.name}`}
                      onClick={() => chooseFile(key, document)}
                      disabled={disabled}
                    >
                      Replace
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              onClick={() => chooseFile(key)}
              disabled={disabled}
            >
              {files.length ? `Add Another ${label}` : `Choose ${label} File`}
            </button>
            {pending && (
              <div className="d-flex align-items-center gap-2 mt-2 small">
                <span className="text-break" role="status">
                  {pending.replacement ? `Replace ${pending.replacement.name} with ` : "Add "}{pending.file.name}
                </span>
                <button
                  type="button"
                  className="btn btn-sm btn-link p-0"
                  onClick={() => onChange(key, null)}
                  disabled={disabled}
                >
                  Clear
                </button>
              </div>
            )}
          </fieldset>
        );
      })}
      <div className="col-12 form-text">
        PDF, XLS, XLSX, ODS, or CSV. Up to 10 MB per file.
      </div>
    </div>
  );
}
