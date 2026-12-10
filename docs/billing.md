# Billing

## Plans

Create plans under **Plans**. A plan defines price, currency, duration, bandwidth
quota, device limit and the protocol set. Accounts linked to a plan renew against it,
and the Telegram bot sells exactly these plans.

## Invoices

- Generated on purchase, renewal or manual creation
- States: unpaid, paid, expired, cancelled
- Paying an invoice extends the linked account automatically
- Export as PDF; bulk export to XLSX from the business report

## Wallet

- Each user has a balance with a full transaction track (top-up, spend, refund, adjust)
- Admins can credit or debit manually with a reason, recorded in the audit log
- Wallet balance can pay invoices and renewals without admin involvement

## Payments

- QR payment methods with multi-currency support
- The user uploads or confirms payment; the admin approves in **Payments**
- Approval credits the wallet or marks the invoice paid and re-enables the account
- Telegram notifies admins on every incoming payment

## Coupons & redeem codes

- Coupons: percentage or fixed discount, usage limit, expiry
- Redeem codes: bulk-generated single-use codes that add balance or a plan

## Referrals

Every user gets a referral link. Completed referrals credit the referrer per your
configured reward. **Referrals** shows per-referrer counts, credited amounts and
conversion.

## Reporting

The business report covers revenue, profit, per-node cost and capacity, and exports to
XLSX for accounting.
