USE `AnsibleForms`;
CREATE TABLE `job_trace_marks` (
  `id` bigint(20) NOT NULL AUTO_INCREMENT,
  `job_id` int(11) NOT NULL,
  -- launch, response, queued, started, or the status the job moved to
  `phase` varchar(20) NOT NULL,
  -- when, at the database's clock (unix milliseconds)
  `at` bigint(20) NOT NULL,
  -- what launched it (the first mark), the request's answer : JSON
  `detail` text DEFAULT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_job_trace_marks_job` (`job_id`, `phase`),
  KEY `idx_job_trace_marks_phase` (`phase`),
  CONSTRAINT `FK_job_trace_marks_jobs` FOREIGN KEY (`job_id`) REFERENCES `jobs` (`id`) ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
