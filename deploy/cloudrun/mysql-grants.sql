-- 微信云托管 MySQL 8 参考授权脚本。
-- 推荐用「数据库管理」或 DMC SQL 窗口由管理员执行；密码请替换为强密码，不要提交到仓库。

CREATE DATABASE IF NOT EXISTS pds
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

-- 应用运行时账号：只授予业务库的增删改查权限。
CREATE USER IF NOT EXISTS 'pds_app'@'%' IDENTIFIED BY 'REPLACE_WITH_APP_PASSWORD';
GRANT SELECT, INSERT, UPDATE, DELETE ON pds.* TO 'pds_app'@'%';

-- 数据库迁移账号：仅在执行 prisma migrate deploy 时使用（需要 DDL 权限）。
-- prisma migrate deploy 不需要影子数据库；prisma migrate dev 才需要额外创建/删除数据库的权限。
CREATE USER IF NOT EXISTS 'pds_migrator'@'%' IDENTIFIED BY 'REPLACE_WITH_MIGRATOR_PASSWORD';
GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, DROP, INDEX, REFERENCES ON pds.* TO 'pds_migrator'@'%';

FLUSH PRIVILEGES;

-- 如果云托管控制台只允许创建一个账号，并且打算使用 RUN_MIGRATIONS_ON_START=true，
-- 则给 pds_app 追加以下 DDL 权限（或把 DATABASE_URL 换成迁移账号）：
-- GRANT CREATE, ALTER, DROP, INDEX, REFERENCES ON pds.* TO 'pds_app'@'%';
