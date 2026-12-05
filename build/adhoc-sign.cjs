// Ad-hoc sign the packed app (no Apple Developer ID yet). Without any
// signature, Apple Silicon Macs report a downloaded app as "damaged".
const { execFileSync } = require("node:child_process");
const path = require("node:path");

exports.default = async function afterSign(context) {
  // Universal builds pack arm64 + x64 into temp dirs first; sign only the merged app.
  if (context.appOutDir.endsWith("-temp")) return;
  if (context.electronPlatformName !== "darwin") return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
};
