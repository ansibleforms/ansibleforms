USE `AnsibleForms`;
CREATE TABLE `runner_checks` (
  -- the runner asked over the network whether it answers (lib/topology.js) : AWX, Jenkins ...
  `runner_id` int(11) NOT NULL,
  -- the SHA-256 of what it was asked with (its address, credential ...) : changed, it is asked again
  `check_key` char(64) NOT NULL,
  -- when it was last asked : the controller node that sets it asks, the others read its answer
  `asked_at` datetime NOT NULL,
  -- what it answered, or why it did not (JSON) ; NULL until its first answer
  `result` text DEFAULT NULL,
  -- when it last answered ; of a runner with a socket, when that was last up (runners/rteHub.js)
  `seen_at` datetime DEFAULT NULL,
  PRIMARY KEY (`runner_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
