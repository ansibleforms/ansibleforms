USE `AnsibleForms`;
CREATE TABLE `content_files` (
  `id` int(11) NOT NULL AUTO_INCREMENT,
  -- the repository holding it (its name under Connections > Repositories) ; '' : a local file,
  -- held by no repository
  `repository` varchar(250) NOT NULL DEFAULT '',
  -- a local file's section (forms, categories, constants, roles, vars, inventories, workflows) ;
  -- '' for a repository's file, which every usage of its repository reads by its own test
  `kind` varchar(20) NOT NULL DEFAULT '',
  -- its path from the root (a repository's folder, models/repo.model.js folderOf), as git names it
  `path` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  -- sha256 of the path : the unique key, a path being too long to index whole
  `path_key` char(64) NOT NULL,
  -- the file, byte for byte (comments, order, layout), and its sha256, size and permission bits
  `content` longblob NOT NULL,
  `sha256` char(64) NOT NULL,
  `size` int(11) NOT NULL DEFAULT 0,
  `mode` smallint(6) NOT NULL DEFAULT 420,
  `modified_at` datetime(3) NOT NULL DEFAULT current_timestamp(3),
  `modified_by` varchar(250) DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_content_files_file` (`repository`, `kind`, `path_key`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
