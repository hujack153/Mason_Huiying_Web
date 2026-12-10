// The local Python editor uses the exact Worker validator and preview renderer.
import {readFileSync} from "node:fs";
import {validate} from "./content-model.js";
import {renderPreview} from "./preview.js";
try {
  const input = JSON.parse(readFileSync(0, "utf8"));
  validate(input.data, Boolean(input.complete), input.sections);
  const result = input.preview ? {html: renderPreview(input.bundle, {...input.preview, data: input.data}, {privateMedia: false})} : {valid: true};
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  process.stdout.write(JSON.stringify({error: error.message || "無法檢查內容。", fieldPath: error.fieldPath}));
}
