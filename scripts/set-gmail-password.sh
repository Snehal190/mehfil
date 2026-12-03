#!/bin/zsh
# Saves your Gmail App Password to the live Vercel site and redeploys it.
# The password is typed hidden, never printed, and never written to any file.
cd "$(dirname "$0")/.." || exit 1
echo "Paste your 16-letter Gmail App Password and press Enter (nothing will show while you type):"
read -s p
p="${p// /}"
echo
if [[ ${#p} -ne 16 ]]; then
  echo "That was ${#p} characters, not 16. Nothing was saved. Run this again with the App Password from myaccount.google.com/apppasswords."
  unset p
  exit 1
fi
printf "%s" "$p" | npx --yes vercel env add SMTP_PASS production --force >/dev/null 2>&1 && echo "Saved to Vercel." || { echo "Could not save to Vercel."; unset p; exit 1; }
unset p
echo "Deploying the live site (about a minute)..."
npx --yes vercel deploy --prod --yes < /dev/null 2>&1 | grep -oE "Production URL: https://[^ \"]+" | head -1
echo "Done. Tell Claude: done"
