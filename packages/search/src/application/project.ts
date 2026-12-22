import { attachmentExtensions } from "@casru/archive";
import { projectDocument, type SearchDocument, type Snapshot } from "../domain/document.js";

export function project(snapshot: Snapshot): SearchDocument {
  return projectDocument(snapshot, attachmentExtensions);
}
