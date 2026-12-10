import { build } from "esbuild";
import {
  mkdir,
  readFile,
  readdir,
  copyFile,
  writeFile,
} from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { LABEL_FONT_FACES } from "../lib/label-font-faces.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const app = join(root, "integrations/paperlesspaper");
const out = join(app, "assets/artwork");
const fontDir = join(root, "public/fonts/label-print");
await mkdir(out, { recursive: true });
const result = await build({
  absWorkingDir: root,
  entryPoints: [join(app, "visual-src/entry.tsx")],
  outfile: join(out, "screen.js"),
  bundle: true,
  format: "esm",
  platform: "browser",
  target: "es2022",
  jsx: "automatic",
  minify: true,
  write: false,
  define: { "process.env.NODE_ENV": '"production"' },
  alias: { "next-i18next/client": join(app, "visual-src/i18n.ts") },
  plugins: [
    {
      name: "portable-label-css",
      setup(builder) {
        builder.onLoad(
          { filter: /label-printer\.module\.css$/ },
          async ({ path }) => ({
            loader: "local-css",
            contents: (await readFile(path, "utf8")).replace(
              /@font-face\s*\{[^}]*\}/g,
              ""
            ),
          })
        );
      },
    },
  ],
});
// The provider serves JS and JSON integration assets. Package the CSS and load only chosen fonts.
const css = result.outputFiles.find((f) => f.path.endsWith(".css")).text;
const js = result.outputFiles.find((f) => f.path.endsWith(".js")).text;
await writeFile(
  join(out, "screen.js"),
  js +
    '\nconst sheet = document.createElement("style");sheet.textContent=' +
    JSON.stringify(css) +
    ";document.head.append(sheet);\n"
);
for (const family of new Set(LABEL_FONT_FACES.map((face) => face.family))) {
  const faces = [];
  for (const face of LABEL_FONT_FACES.filter((f) => f.family === family)) {
    const bytes = await readFile(join(fontDir, face.file));
    faces.push({
      ...face,
      src: "url(data:font/ttf;base64," + bytes.toString("base64") + ")",
    });
  }
  await writeFile(
    join(out, family.replaceAll(" ", "-") + ".json"),
    JSON.stringify(faces)
  );
}
for (const file of (await readdir(fontDir)).filter((file) =>
  file.endsWith(".txt")
)) {
  await copyFile(join(fontDir, file), join(out, file));
}
