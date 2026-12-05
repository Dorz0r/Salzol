# Runs on the home PC (Israeli IP) once a day: downloads the chains that block
# servers abroad and pushes them to the "extra-data" branch, which the GitHub
# workflow merges into the app.
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $repo
git pull --quiet origin main
$chains = "VICTORY_NEW_SOURCE,YAYNO_BITAN_AND_CARREFOUR,HAZI_HINAM,MAHSANI_ASHUK_NEW_SOURCE"
$out = Join-Path $env:TEMP "salzol-extra"
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
python build_data.py --only $chains --force --out (Join-Path $out "data") 2>&1 | Tee-Object -FilePath (Join-Path $repo "pc_update.log")
if (-not (Test-Path (Join-Path $out "data\stores.json"))) { Write-Host "nothing downloaded"; exit 1 }
# publish as a single-commit orphan branch (no history growth)
$wt = Join-Path $env:TEMP "salzol-extra-wt"
if (Test-Path $wt) { git worktree remove --force $wt 2>$null; Remove-Item -Recurse -Force $wt -ErrorAction SilentlyContinue }
git worktree add --detach $wt 2>&1 | Out-Null
Push-Location $wt
git checkout --orphan extra-tmp 2>&1 | Out-Null
git rm -rf --quiet . 2>&1 | Out-Null
Copy-Item -Recurse (Join-Path $out "data") (Join-Path $wt "data")
git add data
git -c user.name="price-bot-pc" -c user.email="price-bot@users.noreply.github.com" commit --quiet -m "extra data $(Get-Date -Format s)"
git push --force --quiet origin extra-tmp:extra-data
Pop-Location
git worktree remove --force $wt
git branch -D extra-tmp 2>&1 | Out-Null
Write-Host "extra data pushed"
