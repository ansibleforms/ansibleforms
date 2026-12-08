USE `AnsibleForms`;
CREATE TABLE `content_file_versions` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- the local file it is a version of (a repository's file has git's history instead)
  `file_id` int(11) NOT NULL,
  -- the file as it was before a save, and who saved over it
  `content` longblob NOT NULL,
  `sha256` char(64) NOT NULL,
  `saved_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `saved_by` varchar(250) DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_content_file_versions_file` (`file_id`, `saved_at`),
  CONSTRAINT `fk_content_file_versions_file` FOREIGN KEY (`file_id`) REFERENCES `content_files` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
