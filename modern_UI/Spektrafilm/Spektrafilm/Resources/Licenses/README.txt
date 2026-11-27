Licences and credits
====================

SpektraLab is free software. This directory contains the application licence,
the terms for the original profiles and derived LUTs, and their credits.

  SpektraLab-GPL-3.0.txt
      The application and the C++ render engine use GPL-3.0-or-later.
      Windows port and corresponding source from each Windows release:
      https://github.com/virtual42/spektralab-win/releases
      Original macOS desktop application and native engine:
      https://github.com/JamesQiu2005/SpektraLab

  Profiles-and-LUTs-CC-BY-SA-4.0.txt
      The 28 film and paper profiles, and the 8 baked print-preview LUTs
      derived from them, by Andrea Volpato, CC BY-SA 4.0.
      https://github.com/andreavolpato/spektrafilm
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
