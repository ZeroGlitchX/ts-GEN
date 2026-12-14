import { mkdir, readFile, writeFile } from "node:fs/promises";
import { build, transform } from "esbuild";

// Keep the preview bundle readable. Minify that same code for the download.
const options = { target: "es2022", legalComments: "inline" };
const [template, image, fontLicense, hashLicense, css, js] = await Promise.all([
    readFile("index.html", "utf8"),
    readFile("assets/standby.png"),
    readFile("assets/press-start-2p-LICENSE.txt", "utf8"),
    readFile("node_modules/fast-sha256/LICENSE", "utf8"),
    build({
        ...options, entryPoints: ["styles.css"], bundle: true, minify: true,
        loader: { ".woff2": "dataurl", ".png": "dataurl" }, write: false
    }),
    build({
        ...options, entryPoints: ["app.js"], bundle: true,
        format: "iife", outfile: "dist/app.js", write: false
    })
]);
const preview = js.outputFiles[0].text;
const app = await transform(preview, { ...options, minify: true });

// The inline module runs after the document is parsed, just like the deferred
// preview script. Fail the build if the template and its entry points drift.
let html = template;
for (const [entry, replacement] of [
    [/<link rel="stylesheet" href="styles\.css">/, `<style>/*\n${fontLicense.trim()}\n\nfast-sha256\n${hashLicense.trim()}\n*/\n${css.outputFiles[0].text}</style>`],
    [/src="assets\/standby\.png"/, `src="data:image/png;base64,${image.toString("base64")}"`],
    [/<script defer src="dist\/app\.js"[^\n]*?<\/script>/, `<script type="module">${app.code}</script>`]
]) {
    if (!entry.test(html)) throw new Error("Missing entry in index.html: " + entry);
    html = html.replace(entry, () => replacement);
}

await mkdir("dist/app", { recursive: true });
await writeFile("dist/app.js", preview);
if (/<(?:script|link|img)\b[^>]*\b(?:src|href)="(?!data:)/i.test(html) || /(?:^|[:\s,])url\((?!["']?data:)/i.test(css.outputFiles[0].text)) {
    throw new Error("Standalone page references an external asset");
}
await writeFile("dist/app/index.html", html);
await writeFile("dist/ts-GEN.html", html);
console.log(`Built dist/app/index.html (${Buffer.byteLength(html)} bytes)`);
