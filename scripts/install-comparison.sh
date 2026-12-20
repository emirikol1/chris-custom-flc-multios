#!/usr/bin/env bash
# Install only a local copy of an already built Linux application. Never run
# the standard system installer or reuse another version's menu entry.
set -euo pipefail

cd "$(dirname "$0")/.."
version=$(node -p "require('./electron/app-version').APP_VERSION")
name="chris-custom-flc-multios-$version"
desktop_class="ChrisCustomFLC-$version"
source_dir="dist/linux-unpacked"
destination="$HOME/.local/opt/$name"
launcher="$HOME/.local/bin/chris-custom-flc-$version"
desktop="${XDG_DATA_HOME:-$HOME/.local/share}/applications/$desktop_class.desktop"
profile="${XDG_CONFIG_HOME:-$HOME/.config}/$name"

if [[ ! -x "$source_dir/chris-custom-flc-multios" ]]; then
  echo "Build the Linux app first with npm run dist:linux." >&2
  exit 1
fi
node - "$source_dir/resources/app.asar" "$version" <<'NODE'
const asar = require('@electron/asar');
const pkg = JSON.parse(asar.extractFile(process.argv[2], 'package.json'));
if (pkg.name !== 'chris-custom-flc-multios' || pkg.version !== process.argv[3]) {
  throw Error('Bundled application and checkout versions differ. Rebuild before installing.');
}
NODE

printf 'App       %s\nLauncher  %s\nMenu      %s\nProfile   %s\n' "$destination" "$launcher" "$desktop" "$profile"
for target in "$destination" "$launcher" "$desktop" "$profile"; do
  if [[ -e "$target" || -L "$target" ]]; then
    printf 'Already exists, leaving everything unchanged: %s\n' "$target" >&2
    exit 1
  fi
done

if [[ ${1:-} == --dry-run ]]; then exit 0; fi
if [[ $# != 0 ]]; then echo "Usage: $0 [--dry-run]" >&2; exit 1; fi

mkdir -p "$(dirname "$destination")" "$(dirname "$launcher")" "$(dirname "$desktop")"
mkdir -m 700 "$destination"
cp -a "$source_dir/." "$destination/"
install -m 644 icon.png "$destination/icon.png"
touch "$destination/resources/flc-comparison"
set -o noclobber
cat > "$launcher" <<LAUNCH
#!/usr/bin/env bash
set -eu
unset ELECTRON_RUN_AS_NODE
exec "\$HOME/.local/opt/$name/chris-custom-flc-multios" --flc-compare --user-data-dir="\${XDG_CONFIG_HOME:-\$HOME/.config}/$name" "\$@"
LAUNCH
chmod 755 "$launcher"
cat > "$desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Chris's Custom FLC MultiOS $version (Comparison)
Comment=Foundry VTT client with a separate profile
Exec="$launcher"
Icon=$destination/icon.png
Terminal=false
Categories=Game;
StartupWMClass=$desktop_class
DESKTOP
