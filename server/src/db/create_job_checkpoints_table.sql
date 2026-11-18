USE `AnsibleForms`;
CREATE TABLE `job_checkpoints` (
  `job_id` int(11) NOT NULL,
  -- the host it is of ('' : the playbook's own, its progress)
  `host` varchar(255) NOT NULL DEFAULT '',
  -- facts (a host's fact cache), var (a registered result, a set_fact, an include_vars) or progress
  `kind` varchar(16) NOT NULL,
  -- the variable's name (a var) ; '' for the others
  `name` varchar(255) NOT NULL DEFAULT '',
  -- its value as JSON, encrypted (a progress : plain JSON, task names only)
  `value` longtext DEFAULT NULL,
  `updated_at` datetime NOT NULL DEFAULT current_timestamp() ON UPDATE current_timestamp(),
  PRIMARY KEY (`job_id`, `host`, `kind`, `name`),
  CONSTRAINT `FK_job_checkpoints_jobs` FOREIGN KEY (`job_id`) REFERENCES `jobs` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
