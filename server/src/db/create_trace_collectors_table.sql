USE `AnsibleForms`;
CREATE TABLE `trace_collectors` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `description` text DEFAULT NULL,
  -- where it listens (OTLP over http) : /v1/traces is added to it
  `url` varchar(500) NOT NULL,
  -- the credential of type tracing its token comes from
  `credential` varchar(250) DEFAULT NULL,
  -- the name its traces are listed under, ansibleforms when empty
  `service_name` varchar(100) DEFAULT NULL,
  -- the share of the jobs it gets, in percent
  `sample_percent` int(11) NOT NULL DEFAULT 100,
  `enabled` tinyint(4) DEFAULT 1,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file it comes from ; NULL for one kept in the app only (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_trace_collectors_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
