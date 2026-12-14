-- 智慧园区设备与字典子系统 · 已有表结构（验收夹具）
-- 只读文本：本文件用于识别复用表，不在任何阶段执行。

CREATE TABLE IF NOT EXISTS `sys_user` (
  `user_id` bigint NOT NULL COMMENT '用户ID',
  `dept_id` bigint NULL COMMENT '部门ID',
  `user_name` varchar(30) NOT NULL COMMENT '用户账号',
  `nick_name` varchar(30) NOT NULL COMMENT '用户昵称',
  `status` char(1) NOT NULL DEFAULT '0' COMMENT '账号状态（0 正常 1 停用）',
  `del_flag` char(1) NOT NULL DEFAULT '0' COMMENT '删除标志（0 正常 2 删除）',
  `create_by` varchar(64) NULL COMMENT '创建者',
  `create_time` datetime NULL COMMENT '创建时间',
  `update_by` varchar(64) NULL COMMENT '更新者',
  `update_time` datetime NULL COMMENT '更新时间',
  PRIMARY KEY (`user_id`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COMMENT = '用户信息表';

INSERT IGNORE INTO `sys_user` (`user_id`, `dept_id`, `user_name`, `nick_name`, `status`, `del_flag`, `create_by`, `create_time`)
VALUES (1, 100, 'admin', '超级管理员', '0', '0', 'admin', '2026-01-01 00:00:00');

CREATE TABLE IF NOT EXISTS `sys_dept` (
  `dept_id` bigint NOT NULL COMMENT '部门ID',
  `parent_id` bigint NULL COMMENT '父部门ID',
  `ancestors` varchar(50) NULL COMMENT '祖级列表',
  `dept_name` varchar(30) NULL COMMENT '部门名称',
  `order_num` int NULL COMMENT '显示顺序',
  `del_flag` char(1) NOT NULL DEFAULT '0' COMMENT '删除标志（0 正常 2 删除）',
  `create_by` varchar(64) NULL COMMENT '创建者',
  `create_time` datetime NULL COMMENT '创建时间',
  PRIMARY KEY (`dept_id`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COMMENT = '部门表';

INSERT IGNORE INTO `sys_dept` (`dept_id`, `parent_id`, `ancestors`, `dept_name`, `order_num`, `del_flag`, `create_by`, `create_time`)
VALUES (100, 0, '0', '智慧园区', 1, '0', 'admin', '2026-01-01 00:00:00'),
       (101, 100, '0,100', '运维一部', 1, '0', 'admin', '2026-01-01 00:00:00');

CREATE TABLE IF NOT EXISTS `smart_park_device` (
  `id` bigint NOT NULL COMMENT '主键',
  `device_code` varchar(64) NOT NULL COMMENT '设备编码',
  `device_name` varchar(100) NOT NULL COMMENT '设备名称',
  `device_type` varchar(32) NULL COMMENT '设备类型',
  `area_id` bigint NULL COMMENT '区域ID',
  `status` char(1) NOT NULL DEFAULT '0' COMMENT '设备状态（0 正常 1 停用）',
  `dept_id` bigint NULL COMMENT '归属部门',
  `create_by` varchar(64) NULL COMMENT '创建者',
  `create_time` datetime NULL COMMENT '创建时间',
  `update_by` varchar(64) NULL COMMENT '更新者',
  `update_time` datetime NULL COMMENT '更新时间',
  `del_flag` char(1) NOT NULL DEFAULT '0' COMMENT '删除标志（0 正常 2 删除）',
  `remark` varchar(255) NULL COMMENT '备注',
  PRIMARY KEY (`id`),
  UNIQUE KEY `uk_device_code` (`device_code`),
  KEY `idx_device_dept` (`dept_id`)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COMMENT = '园区设备表';
