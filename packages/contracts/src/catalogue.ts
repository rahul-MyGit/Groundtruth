import catalogue from "../../../fixtures/expected-fields.json" with { type: "json" };

type DocumentType = keyof typeof catalogue;
export const documentTypes = Object.keys(catalogue) as [DocumentType, ...DocumentType[]];
export { catalogue };
