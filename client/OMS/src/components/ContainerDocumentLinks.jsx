import api from "../api/axios";

export function ContainerDocumentLink({ document, showKind = false }) {
  const { id, kind, name, shipment_key } = document;
  return (
    <a
      href={api.getUri({ url: `/orders/containers/documents/${id}/${kind}/${encodeURIComponent(shipment_key)}` })}
      className="text-break"
    >
      {showKind && `${kind === "invoice" ? "Invoice" : "Packing List"} · `}{name}
    </a>
  );
}

export default function ContainerDocumentLinks({ documents }) {
  if (!documents?.length) return null;

  return (
    <ul className="list-unstyled d-flex flex-wrap gap-3 mb-2" aria-label="Container documents">
      {documents.map((document) => (
        <li key={`${document.id}/${document.kind}/${document.version}`}>
          <ContainerDocumentLink document={document} showKind />
        </li>
      ))}
    </ul>
  );
}
