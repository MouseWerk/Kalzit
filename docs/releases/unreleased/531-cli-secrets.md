## Fixed

- `kalzit db copy` accepts its target in `KALZIT_DB_COPY_TARGET` instead of stopping with
  "unknown variable".
- On deb and rpm installs, `kalzit backup restore`, `kalzit secrets rotate` and `kalzit db copy`
  say how to run them with the secrets key when they cannot find it, and the handbook describes
  those steps. `kalzit secrets rotate` can take the new key as a systemd credential.

## Checklist for Windows (manual)

- Run `kalzit db copy` from an elevated PowerShell with the full path
  `& "C:\Program Files\Kalzit\kalzit.exe"` and the target in `KALZIT_DB_COPY_TARGET`: it starts the
  copy instead of refusing the variable.
