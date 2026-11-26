import { extractText, getDocumentProxy } from "unpdf";

export const parserBuild = "unpdf@2.2.3";

export class DocumentTooLarge extends Error {}

export async function parsePdf(bytes: Buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  try {
    if (pdf.numPages > 25) throw new DocumentTooLarge("PDF exceeds 25 pages.");
    const { text } = await extractText(pdf, { mergePages: false });
    const raw = text.join("\f");
    if (raw.length > 80_000) throw new DocumentTooLarge("PDF exceeds the text limit.");
    return raw;
  } finally {
    await pdf.loadingTask.destroy();
  }
}
