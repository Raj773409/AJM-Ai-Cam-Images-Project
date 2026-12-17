// Standalone local Google stand-in for the E2E run (test only). Usage: node fake-run.mjs <projectDir> <appOrigin>
// Control server on :4556 — POST /add-photo?event=carol, POST /revoke, POST /fail-next, GET /ids
import { readFileSync, readdirSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [project, origin] = process.argv.slice(2);
const { createFakeGoogle } = await import(pathToFileURL(path.join(project, "tests/support/fake-google.mjs")).href);
const CLIENT_ID = "512345678901-ajme2eclientabcdefghijk.apps.googleusercontent.com";
const SECRET = "GOCSPX-ajm-e2e-local-secret-0001";
const fake = createFakeGoogle();
fake.addClient(CLIENT_ID, SECRET, [`${origin}/api/admin/integrations/google/callback`]);
fake.state.user = { emailAddress: "media.team@ajm-example.org", displayName: "AJM Media Team" };

const fx = path.join(project, "tests/fixtures/events");
const sc = path.join(project, "public/scenes");
const read = (dir, f) => readFileSync(path.join(dir, f));

const root = fake.addFolder("AJM Drive");
const events = fake.addFolder("Events", root);
const xmas = fake.addFolder("Christmas Celebration 2026", events);
const xmasOrig = fake.addFolder("Original Photos", xmas);
const xmasProc = fake.addFolder("Processed Photos", xmas);
fake.addFolder("Thumbnails", xmas);
const carol = fake.addFolder("Carol Night 2026", events);
const carolOrig = fake.addFolder("Original Photos", carol);
const youth = fake.addFolder("Youth Fellowship", root);

for (const f of ["a-01.jpg", "a-02.jpg", "a-03.jpg", "a-04.jpg", "a-05.jpg", "a-06.jpg", "a-santa.jpg", "a-lightbox.jpg"]) fake.addFile(f.replace("a-", "XMAS_"), xmasOrig, read(fx, f));
for (const f of ["celebration-900.webp", "m-candles-900.webp", "m-tree-900.webp", "m-gifts-900.webp", "m-lights-900.webp", "nativity-900.webp"]) fake.addFile(f.replace("-900", ""), xmasOrig, read(sc, f), "image/webp");
fake.addFile("XMAS_01-edited.jpg", xmasProc, read(fx, "a-07.jpg")); // processed copy: must never be imported
for (const f of ["b-01.jpg", "b-02.jpg", "b-03.jpg", "b-04.jpg", "b-05.jpg"]) fake.addFile(f.replace("b-", "CAROL_"), carolOrig, read(fx, f));
for (const f of ["m-choir-900.webp", "m-candles-900.webp", "panel-lantern-900.webp"]) fake.addFile(f.replace("-900", ""), carolOrig, read(sc, f), "image/webp");
fake.addFile("CAROL_copy-of-01.jpg", carolOrig, read(fx, "b-01.jpg")); // exact duplicate
fake.addFile("program.pdf", carolOrig, Buffer.from("%PDF-1.4 fake"), "application/pdf"); // not an image
fake.addFile("IMG_9001.heic", carolOrig, Buffer.from("not really heic"), "image/heic"); // unsupported type
fake.addFile("CAROL_broken.jpg", carolOrig, read(fx, "b-02.jpg").subarray(0, 900)); // truncated upload
fake.addFile("youth-1.webp", youth, read(sc, "m-family-900.webp"), "image/webp");

const url = await fake.listen(4555);
console.log(JSON.stringify({ url, clientId: CLIENT_ID, secret: SECRET, root, carolOrig, xmasOrig }));

let extra = 0;
http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const done = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (u.pathname === "/ids") return done({ root, carolOrig, xmasOrig });
  if (u.pathname === "/add-photo") {
    const unused = ["n-m-lights.jpg", "n-m-tree.jpg", "n-cross.jpg", "a-08.jpg"]; // never added above
    const f = unused[extra++ % unused.length];
    return done({ id: fake.addFile(`LATE_${extra}_${f}`, u.searchParams.get("event") === "xmas" ? xmasOrig : carolOrig, read(fx, f)) });
  }
  if (u.pathname === "/revoke") { fake.revokeAll(); return done({ ok: true }); }
  if (u.pathname === "/quota") { fake.state.faults.quota = u.searchParams.get("on") === "1"; return done({ ok: true }); }
  res.writeHead(404); res.end();
}).listen(4556, "127.0.0.1");
