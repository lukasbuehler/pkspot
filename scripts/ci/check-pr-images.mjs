/**
 * Fails when a PR adds or changes image files and its description does not
 * name their source and permission. Everything in the repository is published
 * under its licence, so an image of somebody else needs a clear permission.
 */
import { pathToFileURL } from "node:url";
import {
  baseRef,
  changedFiles,
  descriptionField,
  printable,
  pullRequestBody,
} from "./pr-contribution.mjs";

const IMAGE_FILE =
  /\.(?:png|jpe?g|webp|avif|gif|svg|ico|icns|heic|heif|bmp|tiff?|xcf|psd|eps)$/i;

export function checkImages(files, body) {
  const images = files.map((file) => file.path).filter((path) => IMAGE_FILE.test(path));
  if (images.length === 0) {
    return { ok: true, message: "This pull request adds or changes no images." };
  }

  const list = images.map((path) => `  - ${printable(path)}`).join("\n");
  const missing = ["Image source", "Image permission"].filter(
    (field) => !descriptionField(body, field)
  );
  if (missing.length === 0) {
    return {
      ok: true,
      message: `The description names a source and a permission for these images:\n${list}`,
    };
  }

  return {
    ok: false,
    message: `Thanks for your contribution! This pull request adds or changes images:
${list}

Please say where they come from and why PK Spot may publish them. Missing in
the description: ${missing.join(" and ")}.

Edit the description of the pull request and fill in these two lines. The
check then runs again by itself. For your own images this is enough:

  - Image source: I made them myself
  - Image permission: My own work, published under the MIT License

For images of somebody else, link the source and name its licence, or say who
gave you the permission.`,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const result = checkImages(changedFiles(baseRef()), pullRequestBody());
  console.log(result.message);
  if (!result.ok) {
    console.log("::error::Name the source and permission of the images in the description.");
    process.exitCode = 1;
  }
}
