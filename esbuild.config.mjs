import esbuild from "esbuild";

const options = {
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/*",
    "@lezer/*",
  ],
  format: "cjs",
  target: "es2018",
  logLevel: "info",
  treeShaking: true,
  outfile: "main.js",
};

if (process.argv[2] === "watch") {
  const context = await esbuild.context(options);
  await context.watch();
} else {
  await esbuild.build(options);
}
