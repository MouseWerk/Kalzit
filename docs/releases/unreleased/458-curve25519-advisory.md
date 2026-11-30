## Fixed

- Security: the Curve25519 library that SAML sign-in uses to check signatures is updated to
  5.1.0, which fixes wrong results of its AVX-512 code path (RUSTSEC-2026-0620). Kalzit's own
  builds did not use that code path.
