#!/bin/bash
# bundle-licenses.sh -- put the licence texts the .app is obliged to carry
# into `Spektrafilm/Resources/Licenses/`, from their canonical copies.
#
# HANDOFF-DISTRIBUTION §2.3. Three obligations, and the second is the one that
# is easy to miss:
#
#   GPL-3.0-or-later   the application and the C++ engine. Distributing
#                      binaries requires the licence text and an offer of the
#                      corresponding source.
#   CC BY-SA 4.0       the 28 film and paper profiles, and the 8 baked print
#                      LUTs derived from them. They are Andrea Volpato's, and
#                      the licence names "an app's About screen" as a place
#                      the attribution must survive -- so the bundle carries
#                      the text and the app shows the credit.
#   Apache-2.0         vendored metal-cpp, compiled into the binary.
#
# Copied rather than written by hand, and copied by a script rather than once:
# a licence text that drifts from the code it covers is worse than none, and
# the GPL is 674 lines nobody will diff.
#
# The result is checked in, so a fresh clone builds without running this. Run
# it when a source text changes, and `Tools/check-bundle-resources.sh` (the
# app's pre-build phase) fails the build if the directory is missing.
set -euo pipefail

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
root=$(CDPATH= cd -- "$here/../../.." && pwd)     # the repository
out="$here/../Spektrafilm/Resources/Licenses"
mkdir -p "$out"

# The GPL's written offer: where the source of *this binary* is. It must match
# `AboutWindow.sourceURL`, and `LicensingTests` asserts that it does -- the two
# disagreed through two product renames, with the panel pointing at this
# application and the licence file still pointing at the upstream project,
# which is the source of the profiles and not of this app. If the repository is
# renamed, change it in both places and re-run this script.
source_url="https://github.com/JamesQiu2005/SpektraLab"
# The upstream project, whose profiles and print model this application uses.
# A different work under a different licence; not a substitute for the above.
upstream_url="https://github.com/andreavolpato/spektrafilm"

cp "$root/license/LICENSE" "$out/SpektraLab-GPL-3.0.txt"
cp "$root/license/SPEKTRAFILM_LICENSE.txt" "$out/Profiles-and-LUTs-CC-BY-SA-4.0.txt"
cp "$root/engine/third_party/metal-cpp/LICENSE.txt" "$out/metal-cpp-Apache-2.0.txt"

# The CC BY-SA text asks that changes to the profiles and LUTs be recorded in
# a CHANGELOG shipped beside them, rather than by editing the licence. This is
# that file, and it is written here rather than checked in on its own so it
# stays next to the reason for it.
cat > "$out/Profiles-and-LUTs-CHANGELOG.txt" <<'CHANGELOG'
Changes to the spektrafilm profiles and LUTs in this application
================================================================

Required by SPEKTRAFILM_LICENSE.txt ("Changes to profiles and LUTs should be
tracked in a separate CHANGELOG.txt file shipped with them").

Original author:  Andrea Volpato
Canonical source: https://github.com/andreavolpato/spektrafilm
Licence:          CC BY-SA 4.0


20 film profiles UNMODIFIED, 8 print profiles adapted by SpektraLab
------------------------------------------------------------------

The 20 film profiles match Andrea Volpato's spektrafilm v0.3.3. For the
eight print stocks, SpektraLab added a per-stock data.edr_tone_map to
calibrate Extended Dynamic Range. All other profile fields match upstream.
SpektraLab integrated these tables on 2026-09-17 in commit d04eccf. The
adapted profiles retain their original attribution and CC BY-SA 4.0 licence.

Affected print stocks: fujifilm_crystal_archive_typeii, kodak_2383,
kodak_2393, kodak_ektacolor_edge, kodak_endura_premier, kodak_portra_endura,
kodak_supra_endura and kodak_ultra_endura.


The 8 baked print-preview LUTs  --  DERIVED
-------------------------------------------

Inside `Resources/engine/spektrafilm_constants.bin`, as `print_lut/<stock>`
and `print_lut_axes/<stock>`: one 33x33x33x3 float32 table per print stock,
plus its per-channel density axes.

These are derivatives of the profiles, and the licence is explicit that they
are ("LUTs and similar artifacts are interpreted as direct encodings of the
information in the original profiles"). How they were made:

  - `scripts/bake_all_print_luts.py` evaluated this project's own physical
    print+scan simulation over a 33^3 grid of film densities, for each print
    stock paired with one film stock. The pairing is recorded per stock in
    `Resources/engine/print_luts.json` as `paired_film`, along with whether
    the profile data declared that pairing or the bake chose a default
    (`declared_pairing`).
  - `scanning.glare` is deliberately excluded. It is a spatial, stochastic
    veiling field and cannot be represented in a pointwise table.
  - The output is Display P3 with its transfer function applied, stored
    unclamped -- so a print colour outside P3's gamut is a negative
    coordinate rather than a clipped one.

They are not a scanned reference print. They are this simulation's output.

Distributed under CC BY-SA 4.0, the same licence as the profiles they derive
from, as the share-alike condition requires.


The constants that are not derived from the profiles
----------------------------------------------------

The rest of `spektrafilm_constants.bin` -- the 1931 standard observer, the
illuminant SDs, the colourspace primaries and matrices, the CAT cone
matrices, the Mallett basis, the Hanatos irradiance spectra, and the measured
KG3 and lens filter curves -- is published colour-science data, not Andrea
Volpato's profile work, and is not covered by this file.
CHANGELOG

cat > "$out/README.txt" <<README
Licences and credits
====================

SpektraLab is free software. This directory contains the application licence,
the terms for the original profiles and derived LUTs, and their credits.

  SpektraLab-GPL-3.0.txt
      The application and the C++ render engine use GPL-3.0-or-later.
      Windows port and corresponding source from each Windows release:
      https://github.com/virtual42/spektralab-win/releases
      Original macOS desktop application and native engine:
      $source_url

  Profiles-and-LUTs-CC-BY-SA-4.0.txt
      The 28 film and paper profiles, and the 8 baked print-preview LUTs
      derived from them, by Andrea Volpato, CC BY-SA 4.0.
      $upstream_url
      Redistribution and derivatives must credit the author, link the
      project, and preserve that licence.

  Profiles-and-LUTs-CHANGELOG.txt
      Describes SpektraLab's EDR additions to eight print profiles and how
      the eight print-preview LUTs were derived from the original materials.

  metal-cpp-Apache-2.0.txt
      Apple's C++ bindings for Metal, used by the macOS engine, Apache-2.0.

Andrea Volpato developed the spectral simulation and its original material
profiles. Hanze Qiu's SpektraLab contributed the native engine and Mac app.
The Windows port runs the native pipeline on Vulkan.
README

printf 'licences   -> %s\n' "$out"
ls -1 "$out" | sed 's/^/             /'
