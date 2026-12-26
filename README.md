# Journals

A phone-friendly web app for writing fictional journal entries with a model on OpenRouter. No server and no build step.

## Put it online
1. Upload these files to the root of a public GitHub repository.
2. In the repository: Settings, Pages, "Deploy from a branch", branch `main`, folder `/ (root)`.
3. After a minute or two, open `https://<your-name>.github.io/<repository>/` in Chrome.
4. On the phone, use Chrome's menu, "Add to Home screen".

## Set it up
Create an OpenRouter key with a spending limit just for this app. Enter it in Settings with a writing model ID.
The optional helper model handles timing suggestions, notes and themes.

The key is kept in the browser. Other pages on the same `github.io` account address can read browser storage, so only host your own pages there.

## Character rules
Rules that one character sets for another, with exact wording and an optional consequence. "Save rules and themes"
finds them in an entry; every field can be edited before saving. In a story journal a rule starts at the entry it
came from, so entries placed earlier are told it does not exist yet. Manage them under "Rules and themes".

## Pictures
Tap "Make a picture" under a draft or a kept entry. A draft's picture stays with it: keeping the entry keeps the
picture, and discarding or regenerating the text discards it. The helper model describes one moment, including clothing, and the image
model paints it. Keep, regenerate (with an optional note) or discard. A kept picture can be a reference for later
ones (up to three per journal). Costumes and odd scenes are fine. Sexy outfits and romantic tension are fine; nudity and sex acts are not. Only invented adults are shown. They are included in Export.

Each journal has a character sheet (under Edit journal), one "Name: looks" line per person. It fills in from the
premise, character list and entries, and its words are attached to picture requests. Your wording is never rewritten.

## Spending
The top corner shows what the last entry or picture cost and today's total for your key (UTC day). Tap it for recent
requests. Spending records stay on the device.

## Laptop and phone
Each device keeps its own copy. Export on one, move the zip across (Drive, email, cable) and Import on the other.
Import merges: new items are added, the newer version of an edited entry wins, and deletions carry over.
If the same entry was edited on both devices, only the newer edit is kept. Device clocks decide which is newer.

The zip holds one markdown file per entry, plus the pictures. It never contains your key. Export now and then as a backup.

## What is sent
Every request includes "All characters described are over 18 years old." A new entry also gets the premise,
characters, style, themes, character rules, your seed, and short notes on other entries. Continue and precede also send the full
text of the entry you started from. "See what was sent" under a draft shows the exact request.

## Tests
`node --test tests/*.mjs`
