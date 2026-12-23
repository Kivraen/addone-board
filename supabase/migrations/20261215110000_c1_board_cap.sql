begin;

-- C1, data model 9: at most 5 boards per account.
--
-- The cap already exists as device_identity_settings.max_owned_devices_per_account
-- (20261213100000, default 10), checked by redeem_device_claim_internal when
-- an account would become a board's new owner. It counts approved owner rows,
-- one per board in normal use. This changes the default to 5 and moves the
-- live value from 10 to 5 only if nobody changed it from the default. An
-- account that already owns more keeps its boards; it cannot add another
-- until it is under the cap.

alter table public.device_identity_settings
  alter column max_owned_devices_per_account set default 5;

update public.device_identity_settings
set max_owned_devices_per_account = 5
where id = true
  and max_owned_devices_per_account = 10;

commit;
