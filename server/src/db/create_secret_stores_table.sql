USE `AnsibleForms`;
CREATE TABLE `secret_stores` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  `name` varchar(250) NOT NULL,
  `type` varchar(20) NOT NULL,
  `description` text DEFAULT NULL,
  -- turned off, it is not used : refused where it would be (lib/enabledRecords.js)
  `enabled` tinyint(4) DEFAULT 1,
  `url` varchar(500) NOT NULL,
  `token` text DEFAULT NULL,
  -- a credential whose password is the token (a Vault), or that holds the AppID and client
  -- certificate and key (a CyberArk), instead of the store's own
  `credential` varchar(250) DEFAULT NULL,
  `namespace` varchar(250) DEFAULT NULL,
  `kv_version` tinyint(4) DEFAULT 2,
  `default_mount` varchar(250) DEFAULT NULL,
  `app_id` varchar(250) DEFAULT NULL,
  `client_cert` text DEFAULT NULL,
  `client_key` text DEFAULT NULL,
  `ignore_certs` tinyint(4) DEFAULT 0,
  `ca_bundle` text DEFAULT NULL,
  `cache_ttl_seconds` int(11) DEFAULT 60,
  `extra` text DEFAULT NULL,
  -- writing to it (Settings > Secret stores, Options) : a credential's secret typed in the app is
  -- written to the store on save (secrets/providers write), only below write_prefix
  `write_enabled` tinyint(4) DEFAULT 0,
  `write_prefix` varchar(250) DEFAULT NULL,
  -- a CyberArk's writes go through its PVWA (the CCP only reads) : its address, the credential
  -- of the API user it logs on as and how (cyberark, ldap, radius, windows), and the platform a
  -- new account gets ; write_prefix is then the safes it may write to
  `pvwa_url` varchar(500) DEFAULT NULL,
  `pvwa_credential` varchar(250) DEFAULT NULL,
  `pvwa_auth` varchar(20) DEFAULT NULL,
  `platform_id` varchar(250) DEFAULT NULL,
  `managed` tinyint(4) DEFAULT 0,
  -- the repository and the file (secret-stores/<file>.yaml) it comes from ; NULL for one kept in the app only
  -- (lib/repoObjects)
  `repository` varchar(250) DEFAULT NULL,
  `repo_file` varchar(500) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_AnsibleForms_secret_stores_natural_key` (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8;
