## Improved

- The handbook pages on provisioning and the TypeScript SDK say where to find the organization id: at `/api/me` while signed in. A service account token cannot read `/api/me`; check the id with the token against `/api/orgs/<id>` instead.
