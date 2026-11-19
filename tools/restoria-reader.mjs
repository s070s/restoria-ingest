// Runs Restoria's own quick-start reader and catalogue for the tests of this repo (nothing is sent anywhere).
// Started by `src/restoria-reader.testkit.ts` with Restoria's tsx and tsconfig (the «@/» paths of its sources):
//   node <restoria>/node_modules/tsx/dist/cli.mjs --tsconfig <restoria>/tsconfig.json tools/restoria-reader.mjs <restoria>
// Reads one JSON object from stdin: { cases: [{ name, text, photoNames }], catalogue: boolean }, answers one JSON line.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const restoriaDir = process.argv[2];
const lib = pathToFileURL(join(restoriaDir, "src", "app", "(control-plane)", "restoria", "lib")).href;
const { readQuickstartUpload } = await import(`${lib}/quickstart-read.ts`);
const { QUICKSTART_CATALOGUE } = await import(`${lib}/quickstart-catalogue.ts`);
const { QUICKSTART_KIND, QUICKSTART_LIMITS, TEMPLATE_VERSION } = await import(`${lib}/quickstart-types.ts`);

// A 1x1 PNG: the photos a case names are attached as this picture under their names.
const PICTURE = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const request = JSON.parse(readFileSync(0, "utf8"));
const results = [];
for (const testCase of request.cases) {
  const photos = (testCase.photoNames ?? []).map((name) => ({ name, data: PICTURE }));
  const upload = { file: { name: testCase.name, data: Buffer.from(testCase.text, "utf8").toString("base64") }, photos };
  const outcome = await readQuickstartUpload(upload, { purpose: "create", uiLanguage: "en" });
  results.push({
    refused: outcome.refused,
    problems: outcome.problems.map((problem) => ({ code: problem.code, severity: problem.severity, key: problem.key ?? null, message: problem.message })),
    values: Object.fromEntries(outcome.bundle.document.values),
  });
}

const answer = { results };
if (request.catalogue) {
  answer.catalogue = {
    kind: QUICKSTART_KIND,
    templateVersion: TEMPLATE_VERSION,
    maxPhotos: QUICKSTART_LIMITS.maxPhotos,
    fields: [...QUICKSTART_CATALOGUE.fields.values()].map((field) => ({
      key: field.key,
      type: field.type,
      translatable: field.translatable,
      required: field.required,
      maxLength: field.maxLength ?? null,
      choices: field.choices ? field.choices.map((choice) => ({ value: choice.value, el: choice.label.el })) : null,
    })),
  };
}
console.log(JSON.stringify(answer));
