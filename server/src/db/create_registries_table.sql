USE `AnsibleForms`;
-- the container registries the EE images are pushed to and pulled from (Connections >
-- Registries) : an execution environment definition names one (registry: name). Its name, what it
-- is, its address (a host, its port and path), whether its TLS certificate is checked, and the
-- credential of type registry it logs in with (none : a public registry, used anonymously)
CREATE TABLE `registries` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `description` text DEFAULT NULL,
  -- turned off, it is not used : refused where it would be (lib/enabledRecords.js)
  `enabled` tinyint(4) DEFAULT 1,
  `url` varchar(500) NOT NULL,
  `credential` varchar(250) DEFAULT NULL,
  `tls_verify` tinyint(4) DEFAULT 1,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_registries_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
