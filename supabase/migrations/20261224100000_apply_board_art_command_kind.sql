-- Art after a check-in, part 1 of 2: the new command kind.
--
-- An enum value cannot be used in the transaction that adds it, so this file
-- holds nothing else. Part 2 says what it is for, and how to take both back.

alter type public.device_command_kind add value if not exists 'apply_board_art';
