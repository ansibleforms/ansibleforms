USE `AnsibleForms`;
CREATE TABLE `request_hours` (
  -- one row per hour (its start, UTC), node, way and path or host : the HTTP requests
  `hour` datetime NOT NULL,
  -- in (the server got it) or out (it made it)
  `way` varchar(3) NOT NULL,
  -- the path asked for, without its query and ids, or the host asked ; empty for the ones beyond the
  -- most told apart in an hour
  `name` varchar(250) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  `node` varchar(250) NOT NULL,
  `requests` int(11) NOT NULL,
  `failed` int(11) NOT NULL,
  -- those timed, and how long they took together
  `ended` int(11) NOT NULL,
  `ms` double NOT NULL,
  -- the slowest one
  `highest_ms` double NOT NULL DEFAULT 0,
  PRIMARY KEY (`hour`, `way`, `name`, `node`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
