# Industry profiles

Status: NOT_STARTED beyond the column. Only `GENERAL` exists.

- `industryProfile` is an independent field (`tenants.industry_profile`, default `GENERAL`).
- Profiles are configuration presets. They do not create a separate product or inventory engine.
- The column has a CHECK constraint (`chk_tenants_industry_profile`) that allows only `GENERAL`.
  Adding a value needs a new forward-only migration that widens the CHECK, plus a decision record.
- No industry-specific rules are implemented. Each new value must be confirmed before use, and it
  must not change inventory business rules without confirmation.
