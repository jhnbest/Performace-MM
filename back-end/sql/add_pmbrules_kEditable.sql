-- 绩效加分规则增加“K值是否可编辑”字段
-- 说明：
--   1) K值是否可编辑改为由规则表的 kEditable 字段决定，替代前端写死的规则ID 38。
--   2) 仅“重点任务评级”规则允许编辑K值，当前该规则ID为38，执行前请确认实际ID。
-- 使用前请先在测试库执行验证。

USE `workTimeMM`;

ALTER TABLE `pmbrules`
  ADD COLUMN `kEditable` tinyint NOT NULL DEFAULT '0' COMMENT 'K值是否可编辑（1可编辑，0不可编辑）' AFTER `PBScore`;

UPDATE `pmbrules` SET `kEditable` = 1 WHERE `id` = 38;
