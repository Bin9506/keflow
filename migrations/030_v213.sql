-- 030 v2.13：客户的「产品」（用的是哪个厂家 / 品牌的货，可以选几个）。只加一列，存 JSON 数组，老客户默认空；不动已有数据。
-- 产品字典放在 settings 表的 products 这一项里（默认没有这一项 = 空字典），不用建表。
ALTER TABLE customers ADD COLUMN products TEXT NOT NULL DEFAULT '[]';
