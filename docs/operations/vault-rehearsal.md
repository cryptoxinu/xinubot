# The vault's rehearsal, with one made-up item

For the owner, with a builder beside. About 45 minutes, once, before anything real goes into the vault. It is the
rehearsal of R-275 for the vault, on a real iPhone and a real Mac, and it goes through spike E15's open questions again
in the app itself.

**Enter nothing real before two things are done:** this page has passed, and the recovery key of lane L81b is merged.
Until then the vault opens with this iPhone's face or finger alone. A new face, a lost phone or a new pairing would
close every item for good.

## You need

- The Mac that runs Xinu Bot, an iPhone with Face ID or Touch ID, and a Mac with Touch ID.
- The app from a **signed** build on both. A simulator or an unsigned build proves none of this.
- The one made-up item below, and no other. No real password, card or paper.

| Field | Type this |
|---|---|
| Kind | Login |
| Site | `rehearsal.example` |
| User | `rehearsal` |
| Password | `Rehearsal-Heron-4417` |

## First: the sitting of E15

`spikes/E15/OWNER-STEPS.md`, 40 minutes, in its own small app. Its answers go into
`apps/shared/Packages/XinuPlatform/Sources/Compat/DeviceFacts.swift`, the only file that changes with them. Build and
sign again before you go on.

| Answer of E15 | Value in the file |
|---|---|
| Q2: one face covers signing and opening | `oneFaceSignsAndOpens` |
| Q6: which pictures show the value all the same | `picturesThatShow`, for each system |
| Q7: the copy goes by itself and stays on this device | `pasteboardEndsByItself` |

For this build alone the builder also sets `isOn` of `VaultSetUp` to `true`, in
`apps/shared/Packages/XinuSync/Sources/XinuSync/VaultDesk.swift`. It is off in every other build until lane L81b is
merged, so that no ordinary approval closes the vault for all but one phone. This change is never committed. After the
sitting the owner removes the item, and installs the usual build again.

## Then: the vault

Write down for each step what you saw. **Stop** at the first one that differs and give it to the builder.

| # | Where | Do | Must be so |
|---|---|---|---|
| 1 | iPhone | You, Vault, Add, Login. Type the item, save | No face is asked for. The item stands under "Ask me" |
| 2 | iPhone | Open it, "Show" | One question for your face, and the line that this sets up the vault. The password, and a line that counts down |
| 3 | iPhone | Wait | It hides itself when the time is over |
| 4 | iPhone | "Show" again; go to the app switcher; come back | The switcher shows the cover. On return the value is hidden |
| 5 | iPhone | "Show"; take a screenshot; start a screen recording; share the screen in a call | No picture shows the password. Where one does, the app said so before |
| 6 | iPhone | "Copy"; paste in Notes at once, then after 70 seconds. Paste on the Mac too | Once here, then nothing. On the Mac never |
| 7 | iPhone | "Always", read the sentence, "Allow" | One question for your face. The sentence names the bot and `rehearsal.example` |
| 8 | iPhone | "Ask me" | No question. It holds at once |
| 9 | iPhone | "Never", then "Ask me" | "Never" asks nothing; the way back asks for your face |
| 10 | iPhone | In a chat, touch the lock, type `The wifi word is`, then the password in the masked field, send | The message shows a chip in its place |
| 11 | iPhone | Lock the phone in the middle of typing under the lock. Unlock | The field is empty |
| 12 | iPhone | Airplane mode, open the item, "Show" | It says that your Mac is needed. After "Available offline" the same works in airplane mode |
| 13 | Mac | Vault at the foot of the sidebar; steps 2 to 9 with Touch ID | The same, except that a Mac that has not been let in says so and shows nothing |
| 14 | Host | Restart the Mac, sign in, lock the screen. Do step 7 and 8 again on the iPhone | The same |
| 15 | iPhone | Remove the item | It asks once, with the title. It is gone on both devices |

## Where the value must not be

Do this after step 12 and again after step 15. The builder runs the searches and reads out only the count, which must be
**0** each time.

| Place | How to look |
|---|---|
| The iPhone's app: mirror, outbox, drafts, files to share, previews, saved windows | Xcode, Devices, the app, "Download Container", then the search below in that folder. The container of the share extension too |
| The Mac's app, the same places | The search in `~/Library/Containers`, `~/Library/Group Containers` and `~/Library/Saved Application State`, in the folders that bear the app's name |
| The host's data and its log | The search in the data folder of the installation, on the host |
| System log of each device | `log collect --last 1h` with the iPhone connected and without, then the search in the archive |
| Notices | The notices delivered on both devices: none names the item, the site or the value |
| Suggestions and Spotlight | Search the iPhone and the Mac for `Rehearsal-Heron` and for `rehearsal.example` |
| Crash reports | Settings, Privacy, Analytics Data; on the Mac the Console app: none of the app from this hour, or the search over it |

The search, for the password as text, in the form of a web address and in the system's wide letters:

```sh
grep -rlaE 'Rehearsal-Heron-4417|UmVoZWFyc2FsLUhlcm9uLTQ0MT|R.e.h.e.a.r.s.a.l.-.H.e.r.o.n' FOLDER | wc -l
```

Afterwards delete the downloaded containers, the log archives, the pictures and the recordings of the sitting, and the
note of step 6.

## When it has passed

1. The builder writes the date, the versions of both systems and the results into
   `docs/plan/spike-results/E15.md`. No name of a device, no picture, no value.
2. When L81b is merged, its own rehearsal follows: the item opens from the recovery key on paper.
3. Only then does the first real password go in.
