-- 028 v2.8：精尺只留人和日期；交付四步（下单/送货/安装/验收）；方案/深化的指派与完成时间；提醒带客户；提示音开关
-- 只加列，不动已有数据。老数据的整理在程序启动时做一次（settings.v28_init）
ALTER TABLE customers ADD COLUMN jc_user_id INTEGER;
ALTER TABLE customers ADD COLUMN jc_date TEXT;
ALTER TABLE customers ADD COLUMN dv_order_date TEXT;
ALTER TABLE customers ADD COLUMN dv_arrive_date TEXT;
ALTER TABLE customers ADD COLUMN dv_ship_date TEXT;
ALTER TABLE customers ADD COLUMN dv_install_date TEXT;
ALTER TABLE customers ADD COLUMN dv_installer TEXT;
ALTER TABLE customers ADD COLUMN dv_accept_date TEXT;
ALTER TABLE customers ADD COLUMN dv_accept_photo TEXT;
ALTER TABLE customers ADD COLUMN dv_accept_photo_name TEXT;
ALTER TABLE customers ADD COLUMN dv_issue TEXT;
ALTER TABLE customers ADD COLUMN scheme_assigned_at TEXT;
ALTER TABLE customers ADD COLUMN scheme_done_at TEXT;
ALTER TABLE customers ADD COLUMN scheme_done_by INTEGER;
ALTER TABLE customers ADD COLUMN detail_assigned_at TEXT;
ALTER TABLE customers ADD COLUMN detail_done_at TEXT;
ALTER TABLE customers ADD COLUMN detail_done_by INTEGER;
ALTER TABLE messages ADD COLUMN customer_id INTEGER;
ALTER TABLE users ADD COLUMN notify_sound INTEGER NOT NULL DEFAULT 1;
