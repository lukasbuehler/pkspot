const { redirectMobileEntry, restoreMobileRoute } = require("./mobile-entry.cjs");
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// Configuration map
const CONFIGS = {
  iosdev: "ios-dev",
  androiddev: "android-dev",
  android: "android",
  ios: "ios",
};

// Get configuration from arguments (default to 'mobile')
const args = process.argv.slice(2);
const targetConfig = args[0] || "ios-dev";

if (!CONFIGS[targetConfig]) {
  console.error(`Invalid configuration: ${targetConfig}`);
  console.error(`Available configurations: ${Object.keys(CONFIGS).join(", ")}`);
  process.exit(1);
}

const buildConfig = CONFIGS[targetConfig];

// 1. Run Angular Build
console.log(`Building Angular application for ${targetConfig}...`);
try {
  execFileSync("node", ["scripts/run-angular-build.mjs", `--configuration=${buildConfig}`], {
    cwd: path.resolve(__dirname, ".."),
    stdio: "inherit",
  });
} catch (error) {
  console.error("Build failed:", error);
  process.exit(1);
}

// 2. Post-processing for Capacitor (Base HREF and index.html)
console.log("Post-processing build artifacts for Capacitor...");

const distPath = path.join(__dirname, "../dist/pkspot/browser");
const languages = ["en", "de", "it", "fr", "es", "nl"]; // List all your languages

function readEarlyMapsStartScript(target) {
  const repoRoot = path.resolve(__dirname, "..");
  const envFile = target.startsWith("android")
    ? "src/environments/environment.android.ts"
    : "src/environments/environment.ios.ts";
  const envPath = path.join(repoRoot, envFile);
  const consentPath = path.join(repoRoot, "src/app/services/consent-version.ts");
  if (!fs.existsSync(envPath) || !fs.existsSync(consentPath)) return "";

  const envSource = fs.readFileSync(envPath, "utf8");
  const consentSource = fs.readFileSync(consentPath, "utf8");
  const apiKey = envSource.match(/firebaseConfig\s*:\s*\{[\s\S]*?apiKey\s*:\s*["']([^"']+)["']/)?.[1];
  const mapId = envSource.match(/mapId\s*:\s*["']([^"']*)["']/)?.[1] || "";
  const termsVersion = consentSource.match(/CURRENT_TERMS_VERSION\s*=\s*["']([^"']+)["']/)?.[1];
  if (!apiKey || !termsVersion) return "";

  const mapIdParam = mapId ? `&map_ids=${mapId}` : "";
  const mapsUrl =
    `https://maps.googleapis.com/maps/api/js?key=${apiKey}` +
    `&libraries=marker&v=weekly${mapIdParam}&loading=async&callback=mapsCallback`;

  // Mirrors MapsApiService.getEarlyMapStartScript() so returning mobile users
  // download Google Maps JS and open the tile connection in parallel with
  // Angular bootstrap instead of waiting until MapPageComponent mounts.
  return (
    `try{if(!window.__pkspotRedirecting&&window.self===window.top&&localStorage.getItem("acceptedVersion")===${JSON.stringify(termsVersion)}){` +
    `window.mapsCallback=function(){window.pkspotMapsReady=true};` +
    `var s=document.createElement("script");s.id="pkspot-early-maps-api";` +
    `s.src=${JSON.stringify(mapsUrl)};s.async=true;s.onerror=function(){s.remove()};` +
    `document.head.appendChild(s);` +
    `var l=document.createElement("link");l.rel="preconnect";l.href="https://mapsresources-pa.googleapis.com";` +
    `document.head.appendChild(l)}}catch(e){}`
  );
}

const earlyMapsStartScript = readEarlyMapsStartScript(targetConfig);

languages.forEach((lang) => {
  const langPath = path.join(distPath, lang);
  const indexHtmlPath = path.join(langPath, "index.html");
  const indexCsrPath = path.join(langPath, "index.csr.html");

  // Check if index.html exists, if not, try to copy index.csr.html
  if (!fs.existsSync(indexHtmlPath)) {
    if (fs.existsSync(indexCsrPath)) {
      console.log(`[${lang}] Copying index.csr.html to index.html`);
      fs.copyFileSync(indexCsrPath, indexHtmlPath);
    } else {
      console.warn(`[${lang}] Warning: No index.html or index.csr.html found.`);
      return; // Skip this language
    }
  }

  // A fixed locale base keeps assets valid after restoring a nested SPA route.
  let content = fs.readFileSync(indexHtmlPath, "utf8");
  content = content.replace(/<base href="[^"]*">/, `<base href="/${lang}/">`);
  const headScripts =
    `<script>(${restoreMobileRoute.toString()})(${JSON.stringify(lang)});</script>` +
    (earlyMapsStartScript ? `<script>${earlyMapsStartScript}</script>` : "");
  content = content.replace("</head>", () => `${headScripts}</head>`);
  fs.writeFileSync(indexHtmlPath, content);

});

// 3. Generate Root index.html for Language Redirection
console.log("Generating root index.html for language redirection...");
const rootIndexPath = path.join(distPath, "index.html");

const redirectionScript = `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <title>PK Spot</title>
    <style>
        body {
            background-color: #000;
            color: #fff;
            display: flex;
            justify-content: center;
            align-items: center;
            height: 100vh;
            margin: 0;
            font-family: sans-serif;
            padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
        }
        .loader {
            border: 4px solid #333;
            border-top: 4px solid #fff;
            border-radius: 50%;
            width: 40px;
            height: 40px;
            animation: spin 1s linear infinite;
        }
        @keyframes spin {
            0% { transform: rotate(0deg); }
            100% { transform: rotate(360deg); }
        }
        @media (prefers-color-scheme: light) {
            body { background-color: #f0edf1; color: #1b1b1f; }
            .loader { border-color: #c6c5d0; border-top-color: #1b1b1f; }
        }
    </style>
    <script>
        (${redirectMobileEntry.toString()})();
        window.setTimeout(function () {
            var loader = document.querySelector('.loader');
            var recovery = document.getElementById('mobile-entry-recovery');
            if (loader) loader.hidden = true;
            if (recovery) recovery.hidden = false;
        }, 8000);
    </script>
</head>
<body>
    <div class="loader"></div>
    <noscript><a href="/en/index.html">Open PK Spot in English</a></noscript>
    <!-- Fallback manual selection if JS fails or redirect is slow -->
    <div id="mobile-entry-recovery" hidden role="alert">
        <p>PK Spot could not open this page. Try opening the app again:</p>
        <ul>
            <li><a href="/en/index.html">English</a></li>
            <li><a href="/de/index.html">Deutsch</a></li>
            <li><a href="/it/index.html">Italiano</a></li>
            <li><a href="/fr/index.html">Français</a></li>
            <li><a href="/es/index.html">Español</a></li>
            <li><a href="/nl/index.html">Nederlands</a></li>
            <!-- Add others -->
        </ul>
    </div>
</body>
</html>
`;

fs.writeFileSync(rootIndexPath, redirectionScript);
console.log(`Successfully created ${rootIndexPath}`);

console.log(`Successfully created ${rootIndexPath}`);

// 4. Robust Deduplication: Deduplicate assets & Patch artifacts
console.log("Starting robust asset deduplication & artifact patching...");

const primaryLang = "en";
const assetsFolder = "assets";

function getDirectorySize(dirPath) {
  let size = 0;
  if (!fs.existsSync(dirPath)) return 0;

  const files = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const file of files) {
    const filePath = path.join(dirPath, file.name);
    if (file.isDirectory()) {
      size += getDirectorySize(filePath);
    } else {
      size += fs.statSync(filePath).size;
    }
  }
  return size;
}

function getAllFiles(dirPath, arrayOfFiles) {
  const files = fs.readdirSync(dirPath);

  arrayOfFiles = arrayOfFiles || [];

  files.forEach(function (file) {
    if (fs.statSync(dirPath + "/" + file).isDirectory()) {
      arrayOfFiles = getAllFiles(dirPath + "/" + file, arrayOfFiles);
    } else {
      arrayOfFiles.push(path.join(dirPath, "/", file));
    }
  });

  return arrayOfFiles;
}

let totalSaved = 0;

languages.forEach((lang) => {
  if (lang === primaryLang) return; // Skip primary language

  const langPath = path.join(distPath, lang);
  const assetsPath = path.join(langPath, assetsFolder);

  // 1. Remove duplicate assets folder
  if (fs.existsSync(assetsPath)) {
    const sizeBeforeDelete = getDirectorySize(assetsPath);
    fs.rmSync(assetsPath, { recursive: true, force: true });
    totalSaved += sizeBeforeDelete;
    console.log(
      `[${lang}] Removed duplicate assets (${(
        sizeBeforeDelete /
        1024 /
        1024
      ).toFixed(1)} MB saved)`
    );
  }

  // 2. Patch build artifacts (.js, .html, .css) to reference shared assets from ../en/assets/
  // This fixes the issue where Angular compiles paths like "assets/img.png" into JS code
  const files = getAllFiles(langPath);
  let patchedCount = 0;

  files.forEach((file) => {
    if (
      file.endsWith(".js") ||
      file.endsWith(".html") ||
      file.endsWith(".css")
    ) {
      let content = fs.readFileSync(file, "utf8");
      let originalContent = content;

      // Replace "assets/" with "../en/assets/" (double quotes)
      content = content.replace(/"assets\//g, `"../${primaryLang}/assets/`);

      // Replace 'assets/' with '../en/assets/' (single quotes)
      content = content.replace(/'assets\//g, `'../${primaryLang}/assets/`);

      // Replace `assets/` with `../en/assets/` (backticks)
      content = content.replace(/`assets\//g, `\`../${primaryLang}/assets/`);

      if (content !== originalContent) {
        fs.writeFileSync(file, content);
        console.log(`[${lang}] Patched assets in: ${file}`);
        patchedCount++;
      }
    }
  });

  if (patchedCount > 0) {
    console.log(`[${lang}] Patched ${patchedCount} files to use shared assets`);
  }
});

console.log(
  `\nTotal space saved by deduplication: ${(totalSaved / 1024 / 1024).toFixed(
    1
  )} MB`
);
console.log("Mobile build setup complete.");
