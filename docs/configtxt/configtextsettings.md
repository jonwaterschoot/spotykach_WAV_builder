### Spotykach config file config.txt

The file is `config.txt` in the `SK` folder at the root of the SD card: `SK/config.txt`. The device reads it at power-on, so a change applies from the next power-on.

When reading a card, the builder looks for `SK/config.txt` first, then for `config.txt` at the root of the folder that was picked, so picking the `SK` folder itself also works. It always writes `SK/config.txt`, and creates `SK/` on a blank card.

#### Format Specifications
- **Name/Key**: Exactly 8 characters (ASCII alphanumeric + underscores). Pad with spaces if shorter.
- **Value**: 4-byte numeric value, placed on the line immediately below the setting name.
- **Booleans**: Represented as `0` or `1`.
- **Delimiters**: Newline `\n` separates each entry. The builder puts an empty line between pairs.

Values must be whole numbers: the firmware treats a line with anything other than digits (and a leading `-`) as a setting name, so `0.5` would break the pairing for every line after it.

The builder's parser (`parseConfigText` in [configText.ts](../../src/utils/configText.ts)) is strictly positional: it drops blank lines and walks what remains as two-line pairs. One stray line shifts every pair after it, so a comment line breaks the whole file. Anything the builder needs to keep in the file has to be a normal 8-character key and value pair.

#### Current Settings
Same table as the Spotykach manual. The builder writes the settings in this order.

| Setting | Name | Values | Default |
|---|---|---|---|
| Deck A MIDI channel | `mid_ch_a` | 1 - 16 | 1 |
| Deck B MIDI channel | `mid_ch_b` | 1 - 16 | 2 |
| Start/Stop deck A from MIDI | `mid_ps_a` | 0 / 1 | 0 |
| Start/Stop deck B from MIDI | `mid_ps_b` | 0 / 1 | 0 |
| Enable/disable pre-loading | `pre_load` | 0 / 1 | 1 |
| Disable polyphony in Slice mode Deck A | `slc_mn_a` | 0 / 1 | 0 |
| Disable polyphony in Slice mode Deck B | `slc_mn_b` | 0 / 1 | 0 |
| Start recording right away in Reel and Drift Deck A | `rec_nw_a` | 0 / 1 | 0 |
| Start recording right away in Reel and Drift Deck B | `rec_nw_b` | 0 / 1 | 0 |
| Cue points Deck A | `cue_sm_a` | 0 / 1 / 2 | 0 |
| Cue points Deck B | `cue_sm_b` | 0 / 1 / 2 | 0 |
| Grit mix at power-on Deck A | `grt_mx_a` | 0 - 10 | 3 |
| Grit mix at power-on Deck B | `grt_mx_b` | 0 - 10 | 3 |

- **`pre_load`**: the device remembers the tape and slot of the last sample loaded to the buffer or saved to the card, and loads it again at power-on.
- **`slc_mn`**: 1 disables polyphony in Slice mode, so one slice plays at a time.
- **`rec_nw`**: with 0, recording starts when the deck hears the input. With 1, it starts as soon as record is pressed. Firmware 1.4.2 or later.
- **`cue_sm`**: for samples with more than one cue point. Other samples are not affected. Firmware 1.3.0 or later.
  - **0 ignore:** cue points play no part.
  - **1 snap:** start and size snap to cue points. Hold ALT for a free size.
  - **2 free:** start snaps to cue points and size is free. Hold ALT to snap the size.

  Opt-in in the builder: written only when switched on in the editor, never filled from a default.
- **`grt_mx`**: where each deck's grit mix starts at power-on, in tenths: 3 is 30%. Firmware 1.4.0 or later. The firmware clamps the mix itself but not the knob's starting point, so the builder clamps an out-of-range value to 0 - 10 when it reads the file.

Older firmware ignores settings it does not know.

#### Unknown keys
The builder keeps a pair it does not recognise. It is still a pair, so it consumes two lines like any other, and it is written back verbatim after the known settings. When a newer build learns a key, the value moves out of the unknown pairs into its own field, so a project saved before the builder knew `cue_sm_a` keeps its value. Presets never carry unknown pairs: those belong to the file they were read from, and would add settings to a card that never had them.

#### Editing by hand
Any plain text editor works. TextEdit on macOS saves rich text by default (Format > Make Plain Text first). On Windows, a file renamed with extensions hidden can end up as `config.txt.txt`.

#### UI Integration
Both editors are built on `ConfigForm`:
- **Studio**: the config window, opened from the header (tape icon). It can also load the settings of another project in the work folder.
- **Config mode** at `#/config`: device setup against a bare SD card, with no project or work folder. Without a folder picker it still works through a file input and a download.
- **Presets**: two factory presets, plus your own saved to `localStorage` (`spotykach_config_presets`).
- **USB**: with USB transfer switched on and firmware 1.4.0 or later (protocol 1.1), both editors read and write `config.txt` over the rear USB port. The device applies it from the next power-on.

#### Sync & Export
- **SD Synchronization**: The `config.txt` is part of the project sync system. When pushing to an SD card, the builder will generate the file according to the strict format above.
- **Conflict Resolution**: If a `config.txt` exists on the SD with different settings, the sync modal will flag a conflict and allow you to choose which version to keep.

#### Example File
The same layout as [config_examples/config.txt](config_examples/config.txt).

```txt
mid_ch_a
15

mid_ch_b
16

mid_ps_a
0

mid_ps_b
1
```
