const db = require('../config/db');
const { updateStockQuantity } = require('../utils/stockUtils');
const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');

function numberToWords(num) {
    if (num === 0) return 'Zero';
    const a = ['', 'One ', 'Two ', 'Three ', 'Four ', 'Five ', 'Six ', 'Seven ', 'Eight ', 'Nine ', 'Ten ', 'Eleven ', 'Twelve ', 'Thirteen ', 'Fourteen ', 'Fifteen ', 'Sixteen ', 'Seventeen ', 'Eighteen ', 'Nineteen '];
    const b = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
    if ((num = num.toString()).length > 9) return 'overflow';
    let n = ('000000000' + num).substr(-9).match(/^(\d{2})(\d{2})(\d{2})(\d{1})(\d{2})$/);
    if (!n) return '';
    let str = '';
    str += (n[1] != 0) ? (a[Number(n[1])] || b[n[1][0]] + ' ' + a[n[1][1]]) + 'Crore ' : '';
    str += (n[2] != 0) ? (a[Number(n[2])] || b[n[2][0]] + ' ' + a[n[2][1]]) + 'Lakh ' : '';
    str += (n[3] != 0) ? (a[Number(n[3])] || b[n[3][0]] + ' ' + a[n[3][1]]) + 'Thousand ' : '';
    str += (n[4] != 0) ? (a[Number(n[4])] || b[n[4][0]] + ' ' + a[n[4][1]]) + 'Hundred ' : '';
    str += (n[5] != 0) ? ((str != '') ? 'and ' : '') + (a[Number(n[5])] || b[n[5][0]] + ' ' + a[n[5][1]]) : '';
    return str.trim();
}

const listPurchaseInvoices = async (req, res) => {
    let branchId = req.query.branchId || null;
    if (req.user && req.user.role == 2) {
        branchId = req.user.branch_id;
    }
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 25);
    const search = (req.query.search || '').trim();
    const offset = (page - 1) * limit;

    try {
        let conditions = [];
        let params = [];

        if (branchId) {
            conditions.push('purchaseitembill.purch_branchId = ?');
            params.push(branchId);
        }
        if (search) {
            conditions.push('(purchaseitembill.invoiceNo LIKE ? OR purchaseitembill.pucha_vendorName LIKE ?)');
            params.push(`%${search}%`, `%${search}%`);
        }

        const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

        const mainSql = `SELECT
                purchaseitembill.purchaseItemBillId,
                purchaseitembill.invoiceNo,
                purchaseitembill.invoiceDate,
                purchaseitembill.pucha_vendorName,
                purchaseitembill.purcha_vend_addrs,
                purchaseitembill.rc_no,
                purchaseitembill.rac_date,
                purchaseitembill.purc_basic_total,
                purchaseitembill.purc_tax_total,
                purchaseitembill.purc_grand_total,
                purchaseitembill.bill_status,
                tbl_branch.branch_name
             FROM purchaseitembill
             LEFT JOIN tbl_branch ON tbl_branch.b_id = purchaseitembill.purch_branchId
             ${where}
             ORDER BY purchaseItemBillId DESC
             LIMIT ${limit} OFFSET ${offset}`;

        const countSql = `SELECT COUNT(*) as total FROM purchaseitembill ${where}`;

        const [rows] = params.length ? await db.execute(mainSql, params) : await db.execute(mainSql);
        const [countRows] = params.length ? await db.execute(countSql, params) : await db.execute(countSql);

        res.json({ success: true, data: rows, total: countRows[0].total, page, limit });

    } catch (err) {
        console.error('listPurchaseInvoices error:', err.message || err);
        res.status(500).json({ success: false, message: 'Failed to fetch purchase invoices' });
    }
};

const getPurchaseInvoice = async (req, res) => {
    try {
        console.log("getPurchaseInvoice");
        const [rows] = await db.execute(
            `SELECT tbl_invoice_labour.*, tbl_branch.branch_name FROM tbl_invoice_labour
             LEFT JOIN tbl_branch ON tbl_branch.b_id = tbl_invoice_labour.inv_branch WHERE inv_id = ?`, [req.params.id]);
        if (!rows.length) return res.status(404).json({ success: false, message: 'Not found' });
        const [itemRows] = await db.execute('SELECT * FROM tbl_invoice_labour_cost WHERE ic_inv_id = ?', [req.params.id]);
        res.json({ success: true, invoice: rows[0], items: itemRows });
    } catch (err) { console.error(err); res.status(500).json({ success: false, message: 'Failed to fetch purchase invoice' }); }
};

// save inovice old
const savePurchaseInvoice = async (req, res) => {
    const {
        invoiceNo, branchId, invoiceDate, invoiceTime, supplierName, address,
        rcNo, rcDate, hsnCode, gstin, basicTotal, taxTotal, grandTotal, totalAmount, items
    } = req.body;

    if (!invoiceNo) return res.status(400).json({ success: false, message: 'Invoice number required' });
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        // 1. Check for duplicate Invoice Number
        const [existingBill] = await conn.execute(
            'SELECT purchaseItemBillId FROM purchaseitembill WHERE invoiceNo = ?',
            [invoiceNo]
        );
        if (existingBill.length > 0) {
            await conn.rollback();
            return res.status(400).json({ success: false, message: `Invoice number ${invoiceNo} already exists.` });
        }

        // 2. Check for duplicate Chassis Numbers in items
        const chassisNos = (items || []).map(i => i.chassisNo).filter(c => !!c);
        if (chassisNos.length > 0) {
            // Check within the database
            for (const chassis of chassisNos) {
                const [existingChassis] = await conn.execute(
                    'SELECT purchaseItemId FROM purchaseitem WHERE chassis_no = ? AND LOWER(item_status) = \'available\'',
                    [chassis]
                );
                if (existingChassis.length > 0) {
                    await conn.rollback();
                    return res.status(400).json({ success: false, message: `Chassis number ${chassis} already exists in the system.` });
                }
            }
        }

        // 1. Calculate and map totals
        let totalMasterCost = 0;
        const productIds = (items || []).map(i => i.productId).filter(id => !!id);
        const productCosts = new Map();

        if (productIds.length > 0) {
            const [rows] = await conn.execute(
                `SELECT labour_id, purchase_cost FROM tbl_labour_code WHERE labour_id IN (${productIds.join(',')})`
            );
            rows.forEach(r => productCosts.set(r.labour_id, parseFloat(r.purchase_cost) || 0));
        }

        (items || []).forEach(item => {
            const cost = productCosts.get(item.productId) || 0;
            item.masterCost = cost;
            totalMasterCost += cost;
        });

        const [result] = await conn.execute(
            `INSERT INTO purchaseitembill (
                invoiceNo, purch_branchId, invoiceDate, invoiceTime, pucha_vendorName,
                purcha_vend_addrs, rc_no, rac_date, bill_status, total_bill_amount, hsn_code, purc_gstin,
                purc_basic_total, purc_tax_total, purc_grand_total
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                invoiceNo,
                req.user && req.user.role == 2 ? req.user.branch_id : (branchId || req.query.branchId),
                invoiceDate || new Date(),
                invoiceTime || '',
                supplierName || '',
                address || '',
                rcNo || '',
                rcDate || null,
                0,
                totalMasterCost, // <--- calculated from master costs
                hsnCode || '',
                gstin || '',
                basicTotal || 0,
                taxTotal || 0,
                grandTotal || 0
            ]
        );
        const invId = result.insertId;
        for (const item of (items || [])) {
            await conn.execute(
                `INSERT INTO purchaseitem
                 (purchaseItemBillId, product_id, materialsId, materialName, chassis_no,
                  engine_no, color_name, color_id, p_date, sale_type, lc_rate, branch_transfer, item_status, overall_age, item_hsn_code)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Available', ?, ?)`,
                [
                    invId, item.productId || null, item.prodCode || '', item.description || '',
                    item.chassisNo || '', item.engineNo || '', item.colorName || '', item.colorCode || '',
                    item.mfgDate || invoiceDate || new Date(), item.saleType || '',
                    item.masterCost || 0, // <--- use master cost for lc_rate
                    req.user && req.user.role == 2 ? req.user.branch_id : (branchId || req.query.branchId),
                    item.overall_age || '', item.item_hsn_code || ''
                ]
            );

            // 🔹 Increment stock in tbl_stock
            const effectiveBranchId = req.user && req.user.role == 2 ? req.user.branch_id : (branchId || req.query.branchId);
            await updateStockQuantity(conn, item.productId, effectiveBranchId, 1);
        }
        await conn.commit();
        res.json({ success: true, message: 'Purchase invoice saved', inv_id: invId });
    } catch (err) {
        await conn.rollback();
        console.error('savePurchaseInvoice error:', err);
        res.status(500).json({ success: false, message: 'Failed to save purchase invoice', error: err.message });
    }
    finally { conn.release(); }
};

// new sp for save purchase invoice
// const savePurchaseInvoice = async (req, res) => {
//     try {
//         const d = req.body;
        
//         if (!d.invoiceNo) {
//             return res.status(400).json({ success: false, message: 'Invoice number required' });
//         }

//         const effectiveBranchId = req.user && req.user.role == 2 ? req.user.branch_id : (d.branchId || req.query.branchId);

//         // Preprocess: Filter out items with invalid product IDs (e.g. "null" string, empty string)
//         // This guarantees MySQL's JSON_TABLE will safely parse the remaining items as strict INTs.
//         const validItems = (d.items || []).filter(item => {
//             return item.productId !== null && 
//                    item.productId !== undefined && 
//                    item.productId !== "" && 
//                    item.productId !== "null";
//         });

//         const [result] = await db.execute(
//             "CALL savePurchaseInvoiceSP(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
//             [
//                 d.invoiceNo || "",
//                 effectiveBranchId || null,
//                 d.invoiceDate || null,
//                 d.invoiceTime || "",
//                 d.supplierName || "",
//                 d.address || "",
//                 d.rcNo || "",
//                 d.rcDate || null,
//                 d.hsnCode || "",
//                 d.gstin || "",
//                 d.basicTotal || 0,
//                 d.taxTotal || 0,
//                 d.grandTotal || 0,
//                 d.totalAmount || 0,
//                 JSON.stringify(validItems)
//             ]
//         );

//         const responseRow = result[0][0];
//         const invId = responseRow.inv_id;
//         const message = responseRow.message;

//         if (invId === -1) {
//             return res.status(500).json({ success: false, message: message });
//         }

//         if (invId === -2) {
//             return res.status(400).json({ success: false, message: message });
//         }

//         if (invId === -3) {
//             return res.status(400).json({ success: false, message: message });
//         }

//         return res.status(200).json({
//             success: true,
//             message: message,
//             inv_id: invId
//         });

//     } catch (err) {
//         console.error("savePurchaseInvoice error:", err);
//         res.status(500).json({
//             success: false,
//             message: "Failed to save purchase invoice",
//             error: err.message
//         });
//     }
// };

const createPurchasePdf = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT pb.*, b.branch_name, b.branch_address, b.branch_ph, b.branch_gstin, b.logo_id 
             FROM purchaseitembill pb
             LEFT JOIN tbl_branch b ON b.b_id = pb.purch_branchId
             WHERE pb.purchaseItemBillId = ? ${req.user && req.user.role == 2 ? 'AND pb.purch_branchId = ?' : ''}`,
            req.user && req.user.role == 2 ? [req.params.id, req.user.branch_id] : [req.params.id]
        );

        if (!records.length) return res.status(404).json({ success: false, message: 'Purchase invoice not found' });
        const data = records[0];
        const [items] = await db.execute('SELECT * FROM purchaseitem WHERE purchaseItemBillId = ?', [req.params.id]);

        const [brandRows] = await db.execute('SELECT brand_name, brand_title, brand_address, brand_state_code FROM tbl_brand_config WHERE brand_status = 1 LIMIT 1');
        const activeBrand = (brandRows && brandRows.length > 0) ? String(brandRows[0].brand_name).toLowerCase().trim() : 'ktm';
        const brandTitle = (brandRows && brandRows.length > 0 && brandRows[0].brand_title) ? brandRows[0].brand_title : 'SARATHY MOTORS';
        const brandAddress = (brandRows && brandRows.length > 0 && brandRows[0].brand_address) ? brandRows[0].brand_address : 'Sarathy Bajaj Pallimukku Kollam Kerala State';
        const brandStateCode = (brandRows && brandRows.length > 0 && brandRows[0].brand_state_code) ? brandRows[0].brand_state_code : 'Code: 32 Kerala [State Code : 32]';

        let piLogoFileName = 'KtmLogo.png';
        if (activeBrand === 'bajaj') {
            piLogoFileName = 'BajajLogo.png';
        }
        let dynamicLogoPath = path.join(__dirname, '../public', piLogoFileName);

        if (data.logo_id) {
            const [logoRows] = await db.execute('SELECT logo_url FROM logo_master WHERE logo_id = ? AND is_active = 1', [data.logo_id]);
            if (logoRows && logoRows.length > 0) {
                const fetchedLogoPath = path.join(__dirname, '../public', logoRows[0].logo_url);
                if (fs.existsSync(fetchedLogoPath)) {
                    dynamicLogoPath = fetchedLogoPath;
                }
            }
        }

        const doc = new PDFDocument({ margin: 30, size: 'A4', bufferPages: true });
        let filename = `Purchase_${data.invoiceNo}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        doc.pipe(res);

        const col = {
            sl: 40, pcode: 75, pname: 125, chassis: 195, engine: 265, color: 325, ccode: 385, date: 425, amt: 495, end: 565
        };

        const drawHeaders = (isFirstPage) => {
            if (isFirstPage) {
                // --- Header Section ---
                doc.font('Times-Bold').fontSize(7.5).text('Branch Address:', 40, 30);
                doc.font('Times-Bold').fontSize(8.5).text(data.branch_name || '', 40, 42);
                doc.font('Times-Roman').fontSize(7).text(data.branch_address ? data.branch_address.replace(/\r/g, '') : '', 40, 54, { width: 200, lineGap: -1 });
                doc.text(`PH : ${data.branch_ph || ''}`, 40, doc.y + 1);

                doc.font('Times-Bold').fontSize(9).text(brandTitle, 30, 30, { width: 535, align: 'center' });
                doc.font('Times-Roman').fontSize(7.5).text(`${brandAddress}\n${brandStateCode}`, 30, 42, { width: 535, align: 'center' });

                // Render dynamic logo according to active brand
                if (fs.existsSync(dynamicLogoPath)) {
                    doc.image(dynamicLogoPath, 460, 20, { width: 100 });
                } else {
                    doc.fontSize(22).font('Times-Bold').text(activeBrand.toUpperCase(), 450, 30, { align: 'right' });
                }

                doc.font('Times-Bold').fontSize(7.5).text(`GSTIN:`, 40, 105);
                doc.font('Times-Bold').fontSize(9).text(data.branch_gstin || '', 40, 116);

                doc.fontSize(14).font('Times-Bold').text('Purchase Invoice', 30, 105, { width: 535, align: 'center' });

                doc.moveTo(40, 130).lineTo(565, 130).stroke();

                // --- Details Section ---
                let detailY = 140;
                doc.font('Times-Bold').fontSize(7.5);
                doc.text('Invoice No.', 40, detailY);
                doc.text(':', 115, detailY);
                doc.font('Times-Roman').text(data.invoiceNo, 125, detailY);

                doc.font('Times-Bold').text('Billed TO', 380, detailY);
                doc.text(':', 470, detailY);
                doc.font('Times-Roman').text((data.pucha_vendorName || '').trim(), 480, detailY);

                detailY += 15;
                doc.font('Times-Bold').text('Invoice Date', 40, detailY);
                doc.text(':', 115, detailY);
                doc.font('Times-Roman').text(data.invoiceDate ? new Date(data.invoiceDate).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', 125, detailY);

                doc.font('Times-Bold').text('Customer Address.', 380, detailY);
                doc.text(':', 470, detailY);
                doc.font('Times-Roman').text(data.purcha_vend_addrs ? data.purcha_vend_addrs.replace(/\r/g, '').replace(/\n/g, ' ') : '', 480, detailY, { width: 100 });

                const addrHeight = doc.y - detailY;

                detailY += Math.max(15, addrHeight);
                doc.font('Times-Bold').text('Rc Date.', 40, detailY);
                doc.text(':', 115, detailY);
                doc.font('Times-Roman').text(data.rac_date ? new Date(data.rac_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', 125, detailY);

                doc.font('Times-Bold').text('RC No :', 380, detailY);
                doc.font('Times-Roman').text(`: ${data.rc_no || ''}`, 480, detailY);

                detailY += 15;
                doc.font('Times-Bold').text('Vendor GSTIN :', 380, detailY);
                doc.font('Times-Roman').text(`: ${data.purc_gstin || ''}`, 480, detailY);

                doc.moveTo(40, detailY + 20).lineTo(565, detailY + 20).stroke();
                return detailY + 30;
            } else {
                return 40;
            }
        };

        const drawTableLines = (y, height) => {
            doc.rect(col.sl, y, col.end - col.sl, height).stroke();
            doc.moveTo(col.pcode, y).lineTo(col.pcode, y + height).stroke();
            doc.moveTo(col.pname, y).lineTo(col.pname, y + height).stroke();
            doc.moveTo(col.chassis, y).lineTo(col.chassis, y + height).stroke();
            doc.moveTo(col.engine, y).lineTo(col.engine, y + height).stroke();
            doc.moveTo(col.color, y).lineTo(col.color, y + height).stroke();
            doc.moveTo(col.ccode, y).lineTo(col.ccode, y + height).stroke();
            doc.moveTo(col.date, y).lineTo(col.date, y + height).stroke();
            doc.moveTo(col.amt, y).lineTo(col.amt, y + height).stroke();
        };

        const drawTableHeader = (y) => {
            doc.font('Times-Bold').fontSize(6);
            doc.rect(col.sl, y, col.end - col.sl, 25).stroke();
            doc.text('SL.No.', col.sl + 2, y + 5);
            doc.text('PRODUCT\nCODE', col.pcode + 1, y + 5);
            doc.text('PRODUCT NAME', col.pname + 1, y + 10);
            doc.text('CHASSIS NO', col.chassis + 1, y + 10);
            doc.text('ENGINE NO', col.engine + 1, y + 10);
            doc.text('COLOR', col.color + 1, y + 10);
            doc.text('COLOR\nCODE', col.ccode + 1, y + 5);
            doc.text('DATE', col.date + 1, y + 10);
            doc.text('AMOUNT', col.amt + 1, y + 10);

            doc.moveTo(col.pcode, y).lineTo(col.pcode, y + 25).stroke();
            doc.moveTo(col.pname, y).lineTo(col.pname, y + 25).stroke();
            doc.moveTo(col.chassis, y).lineTo(col.chassis, y + 25).stroke();
            doc.moveTo(col.engine, y).lineTo(col.engine, y + 25).stroke();
            doc.moveTo(col.color, y).lineTo(col.color, y + 25).stroke();
            doc.moveTo(col.ccode, y).lineTo(col.ccode, y + 25).stroke();
            doc.moveTo(col.date, y).lineTo(col.date, y + 25).stroke();
            doc.moveTo(col.amt, y).lineTo(col.amt, y + 25).stroke();
            return y + 25;
        };

        let currentY = drawHeaders(true);
        currentY = drawTableHeader(currentY);

        doc.font('Times-Roman').fontSize(6.5);
        let itemsSum = 0;
        items.forEach((item, idx) => {
            let rowH = 20;
            const itemRate = parseFloat(item.lc_rate || 0);
            itemsSum += itemRate;

            if (currentY + rowH > 750) {
                doc.addPage();
                currentY = drawTableHeader(40);
                doc.font('Times-Roman').fontSize(6.5);
            }
            drawTableLines(currentY, rowH);
            doc.text(idx + 1, col.sl + 5, currentY + 7);
            doc.text(item.materialsId || '', col.pcode + 2, currentY + 7);
            doc.text(item.materialName || '', col.pname + 2, currentY + 7, { width: col.chassis - col.pname - 4 });
            doc.text(item.chassis_no || '', col.chassis + 2, currentY + 7);
            doc.text(item.engine_no || '', col.engine + 2, currentY + 7);
            doc.text(item.color_name || '', col.color + 2, currentY + 7, { width: col.ccode - col.color - 4 });
            doc.text(item.color_id || '', col.ccode + 2, currentY + 7);
            doc.text(item.p_date ? new Date(item.p_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', col.date + 2, currentY + 7);
            doc.text(itemRate.toFixed(2), col.amt, currentY + 7, { width: col.end - col.amt - 2, align: 'right' });
            currentY += rowH;
        });

        // Check if totals row fits on page
        if (currentY + 100 > 750) {
            doc.addPage();
            currentY = 40;
        }

        // Totals
        doc.font('Times-Bold');
        doc.rect(col.sl, currentY, col.end - col.sl, 12).stroke();
        doc.text('TOTAL', col.pname, currentY + 3.5);
        doc.text(itemsSum.toFixed(2), col.amt, currentY + 3.5, { width: col.end - col.amt - 2, align: 'right' });
        doc.moveTo(col.amt, currentY).lineTo(col.amt, currentY + 12).stroke();
        doc.moveTo(col.pname, currentY).lineTo(col.pname, currentY + 12).stroke(); // Line before TOTAL text

        currentY += 12;
        const grandTotal = Math.round(itemsSum);
        const roundOff = (grandTotal - itemsSum).toFixed(2);

        const drawSummaryRow = (label, value, y) => {
            doc.rect(col.ccode, y, col.amt - col.ccode, 12).stroke();
            doc.rect(col.amt, y, col.end - col.amt, 12).stroke();
            doc.font('Times-Bold').text(label, col.ccode + 2, y + 3);
            doc.font('Times-Roman').text(parseFloat(value || 0).toFixed(2), col.amt, y + 3, { width: col.end - col.amt - 2, align: 'right' });
        };

        drawSummaryRow('Round Off', roundOff, currentY);
        currentY += 12;
        doc.rect(col.ccode, currentY, col.amt - col.ccode, 12).stroke();
        doc.rect(col.amt, currentY, col.end - col.amt, 12).stroke();
        doc.font('Times-Bold').text('Total Amount', col.ccode + 2, currentY + 3);
        doc.text(grandTotal.toFixed(2), col.amt, currentY + 3, { width: col.end - col.amt - 2, align: 'right' });

        currentY += 12;
        // Amount in words
        const leftWidth = 100;
        const rightWidth = col.end - col.sl - leftWidth;
        doc.rect(col.sl, currentY, leftWidth, 18).stroke();
        doc.rect(col.sl + leftWidth, currentY, rightWidth, 18).stroke();
        doc.font('Times-Bold').fontSize(7.5).text('AMOUNT IN WORDS', col.sl + 5, currentY + 5);
        doc.fontSize(8.5).text(`RS: ${numberToWords(Math.round(grandTotal))}`, col.sl + leftWidth + 5, currentY + 5, { width: rightWidth - 10 });

        currentY += 25;
        doc.fontSize(8).text('Tax amount payable on reverse charges (in Rs.) : Nil', col.sl, currentY);

        currentY += 50;
        doc.text('Sign of Customer Or His Agent', col.sl, currentY);
        doc.text('Thank You & Happy Riding', 200, currentY, { align: 'center', width: 250 });
        doc.font('Times-Bold').text(brandTitle, col.end - 120, currentY, { width: 120, align: 'center' });
        doc.font('Times-Roman').fontSize(8).text('Authorised Signatory', col.end - 120, currentY + 12, { width: 120, align: 'center' });

        doc.moveTo(col.sl, currentY + 30).lineTo(col.end, currentY + 30).dash(2, { space: 2 }).stroke().undash();

        // Add page numbers
        const totalPages = doc.bufferedPageRange().count;
        for (let i = 0; i < totalPages; i++) {
            doc.switchToPage(i);
            const now = new Date();
            const dateStr = now.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', month: 'long', day: 'numeric', year: 'numeric' });
            const timeStr = now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).toLowerCase();

            doc.font('Times-Roman').fontSize(7).text(`Printed On: ${dateStr}, ${timeStr}`, col.sl, 800);
            doc.text(`Page ${i + 1}/${totalPages}`, col.end - 45, 800);
        }

        doc.end();

    } catch (err) {
        console.error('Purchase PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Purchase PDF' });
    }
};

const getModelColors = async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT mod_code, mod_name
             FROM tbl_model
             WHERE mod_code IS NOT NULL AND TRIM(mod_code) <> ''
             ORDER BY mod_name, mod_code`
        );
        res.json({ success: true, data: rows });
    } catch (err) {
        console.error('getModelColors error:', err);
        res.status(500).json({ success: false, message: 'Failed to fetch model colors' });
    }
};

const getPurchaseInvoiceByNo = async (req, res) => {
    try {
        const invoiceNo = req.params.no;
        const [billRows] = await db.execute(
            `SELECT pb.*, b.branch_name as branchName 
             FROM purchaseitembill pb
             LEFT JOIN tbl_branch b ON b.b_id = pb.purch_branchId
             WHERE pb.invoiceNo = ?`, [invoiceNo]
        );

        if (!billRows.length) return res.status(404).json({ success: false, message: 'Purchase invoice not found' });

        const bill = billRows[0];
        const [itemRows] = await db.execute(
            `SELECT * FROM purchaseitem WHERE purchaseItemBillId = ?`, [bill.purchaseItemBillId]
        );

        const data = {
            invoiceNo: bill.invoiceNo,
            branchId: bill.purch_branchId,
            branchName: bill.branchName,
            invoiceDate: bill.invoiceDate,
            supplierName: bill.pucha_vendorName,
            address: bill.purcha_vend_addrs,
            rcNo: bill.rc_no,
            rcDate: bill.rac_date,
            gstin: bill.purc_gstin,
            hsnCode: bill.hsn_code,
            basicTotal: bill.purc_basic_total,
            taxTotal: bill.purc_tax_total,
            grandTotal: bill.purc_grand_total,
            items: itemRows.map(item => ({
                purchaseItemId: item.purchaseItemId,
                productId: item.product_id,
                prodCode: item.materialsId,
                description: item.materialName,
                chassisNo: item.chassis_no,
                engineNo: item.engine_no,
                colorCode: item.color_id,
                colorName: item.color_name,
                mfgDate: item.p_date,
                saleType: item.sale_type,
                amount: item.lc_rate
            }))
        };

        res.json({ success: true, data });
    } catch (err) {
        console.error('getPurchaseInvoiceByNo error:', err);
        res.status(500).json({ success: false, message: 'Failed to fetch invoice details' });
    }
};


// updatePurchaseInvoice old
const updatePurchaseInvoice = async (req, res) => {
    const invoiceNo = req.params.no;
    const {
        branchId, invoiceDate, supplierName, address, rcNo, rcDate, hsnCode, gstin,
        basicTotal, taxTotal, grandTotal, items
    } = req.body;

    // Check for internal duplicates in items list
    const internalChassisSet = new Set();
    const duplicateChassisList = [];
    for (const item of (items || [])) {
        const c = (item.chassisNo || '').trim();
        if (c) {
            if (internalChassisSet.has(c)) {
                duplicateChassisList.push(c);
            }
            internalChassisSet.add(c);
        }
    }
    if (duplicateChassisList.length > 0) {
        return res.status(400).json({ success: false, message: `Duplicate Chassis Number found in this bill: ${duplicateChassisList[0]}` });
    }

    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        const [billRows] = await conn.execute(
            'SELECT purchaseItemBillId FROM purchaseitembill WHERE invoiceNo = ?', [invoiceNo]
        );
        if (!billRows.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, message: 'Invoice not found' });
        }
        const billId = billRows[0].purchaseItemBillId;

        // 1. Check for duplicate Chassis Numbers in other items
        const chassisNos = (items || []).map(i => i.chassisNo).filter(c => !!c);
        for (const chassis of chassisNos) {
            const [existingChassis] = await conn.execute(
                'SELECT purchaseItemId FROM purchaseitem WHERE chassis_no = ? AND purchaseItemBillId <> ? AND LOWER(item_status) = \'available\'',
                [chassis, billId]
            );
            if (existingChassis.length > 0) {
                await conn.rollback();
                return res.status(400).json({ success: false, message: `Chassis number ${chassis} already exists in another bill.` });
            }
        }

        // 1. Calculate and map totals
        let totalMasterCost = 0;
        const productIds = (items || []).map(i => i.productId).filter(id => !!id);
        const productCosts = new Map();

        if (productIds.length > 0) {
            const [rows] = await conn.execute(
                `SELECT labour_id, purchase_cost FROM tbl_labour_code WHERE labour_id IN (${productIds.join(',')})`
            );
            rows.forEach(r => productCosts.set(r.labour_id, parseFloat(r.purchase_cost) || 0));
        }

        (items || []).forEach(item => {
            const cost = productCosts.get(item.productId) || 0;
            item.masterCost = cost;
            totalMasterCost += cost;
        });

        // 2. Update main bill
        await conn.execute(
            `UPDATE purchaseitembill SET 
                purch_branchId = ?, invoiceDate = ?, pucha_vendorName = ?, purcha_vend_addrs = ?,
                rc_no = ?, rac_date = ?, purc_basic_total = ?, purc_tax_total = ?,
                purc_grand_total = ?, total_bill_amount = ?, purc_gstin = ?, hsn_code = ?
             WHERE purchaseItemBillId = ?`,
            [
                branchId, invoiceDate, supplierName, address, rcNo, rcDate || null,
                basicTotal || 0, taxTotal || 0, grandTotal || 0, totalMasterCost, gstin, hsnCode, billId
            ]
        );

        // 3. Simplistic update for items: Delete existing and re-insert 
        await conn.execute('DELETE FROM purchaseitem WHERE purchaseItemBillId = ?', [billId]);

        for (const item of (items || [])) {
            await conn.execute(
                `INSERT INTO purchaseitem
                 (purchaseItemBillId, product_id, materialsId, materialName, chassis_no,
                  engine_no, color_name, color_id, p_date, sale_type, lc_rate, branch_transfer, item_status, overall_age, item_hsn_code)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Available', ?, ?)`,
                [
                    billId, item.productId || null, item.prodCode || '', item.description || '',
                    item.chassisNo || '', item.engineNo || '', item.colorName || '', item.colorCode || '',
                    item.mfgDate || invoiceDate || new Date(), item.saleType || '',
                    item.masterCost || 0, branchId, item.overall_age || '', item.item_hsn_code || ''
                ]
            );
        }

        await conn.commit();
        res.json({ success: true, message: 'Purchase invoice updated successfully' });
    } catch (err) {
        await conn.rollback();
        console.error('updatePurchaseInvoice error:', err);
        res.status(500).json({ success: false, message: 'Failed to update purchase invoice' });
    } finally {
        conn.release();
    }
};

// new sp for update purchase invoice
// const updatePurchaseInvoice = async (req, res) => {
//     try {
//         const invoiceNo = req.params.no;
//         const d = req.body;
        
//         // Check for internal duplicates in items list
//         const internalChassisSet = new Set();
//         const duplicateChassisList = [];
//         for (const item of (d.items || [])) {
//             const c = (item.chassisNo || '').trim();
//             if (c) {
//                 if (internalChassisSet.has(c)) {
//                     duplicateChassisList.push(c);
//                 }
//                 internalChassisSet.add(c);
//             }
//         }
//         if (duplicateChassisList.length > 0) {
//             return res.status(400).json({ success: false, message: `Duplicate Chassis Number found in this bill: ${duplicateChassisList[0]}` });
//         }

//         const validItems = (d.items || []).filter(item => {
//             return item.productId !== null && 
//                    item.productId !== undefined && 
//                    item.productId !== "" && 
//                    item.productId !== "null";
//         });

//         const [result] = await db.execute(
//             "CALL updatePurchaseInvoiceSP(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
//             [
//                 invoiceNo || "",
//                 d.branchId || null,
//                 d.invoiceDate || null,
//                 d.supplierName || "",
//                 d.address || "",
//                 d.rcNo || "",
//                 d.rcDate || null,
//                 d.hsnCode || "",
//                 d.gstin || "",
//                 d.basicTotal || 0,
//                 d.taxTotal || 0,
//                 d.grandTotal || 0,
//                 JSON.stringify(validItems)
//             ]
//         );

//         const responseRow = result[0][0];
//         const invId = responseRow.inv_id;
//         const message = responseRow.message;

//         if (invId === -1) {
//             return res.status(500).json({ success: false, message: message });
//         }

//         if (invId === -2) {
//             return res.status(404).json({ success: false, message: message });
//         }

//         if (invId === -3) {
//             return res.status(400).json({ success: false, message: message });
//         }

//         return res.status(200).json({
//             success: true,
//             message: message
//         });

//     } catch (err) {
//         console.error("updatePurchaseInvoice error:", err);
//         res.status(500).json({
//             success: false,
//             message: "Failed to update purchase invoice",
//             error: err.message
//         });
//     }
// };

const createPurchasePdfByNo = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT purchaseItemBillId FROM purchaseitembill WHERE invoiceNo = ?`, [req.params.no]
        );
        if (!records.length) return res.status(404).json({ success: false, message: 'Purchase invoice not found' });
        req.params.id = records[0].purchaseItemBillId;
        return createPurchasePdf(req, res);
    } catch (err) {
        console.error('Purchase PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Purchase PDF' });
    }
};

const deletePurchaseInvoice = async (req, res) => {
    const id = req.params.id;
    if (!id) return res.status(400).json({ success: false, message: 'ID required' });
    const conn = await db.getConnection();
    try {
        // 1. Check all vehicles availability first (dirty read is fine as per user)
        const [items] = await conn.execute(
            'SELECT purchaseItemId, product_id, branch_transfer, item_status, chassis_no FROM purchaseitem WHERE purchaseItemBillId = ?',
            [id]
        );

        if (!items.length) {
            conn.release();
            return res.status(404).json({ success: false, message: 'Purchase Invoice not found or has no items.' });
        }

        const unavailableItems = items.filter(item => item.item_status !== 'Available');
        if (unavailableItems.length > 0) {
            conn.release();
            const chassisNos = unavailableItems.map(item => item.chassis_no || 'Unknown').join(', ');
            return res.status(400).json({ 
                success: false, 
                message: `Cannot delete invoice: The following vehicles are no longer Available (transferred or delivered) - Chassis No: ${chassisNos}` 
            });
        }

        // 2. Compute stock updates (decrement) outside transaction
        const stockUpdates = {};
        for (const item of items) {
            if (item.product_id && item.branch_transfer) {
                const key = `${item.product_id}_${item.branch_transfer}`;
                stockUpdates[key] = (stockUpdates[key] || 0) + 1;
            }
        }

        // 3. Start transaction
        await conn.beginTransaction();

        for (const key of Object.keys(stockUpdates)) {
            const [productId, branchId] = key.split('_');
            const count = stockUpdates[key];
            await updateStockQuantity(conn, productId, branchId, -count);
        }

        // 4. Delete items and bill (and revert branch transfer if applicable)
        const [billRows] = await conn.execute(
            'SELECT invoiceNo, purch_branchId FROM purchaseitembill WHERE purchaseItemBillId = ?',
            [id]
        );

        await conn.execute('DELETE FROM purchaseitem WHERE purchaseItemBillId = ?', [id]);
        await conn.execute('DELETE FROM purchaseitembill WHERE purchaseItemBillId = ?', [id]);

        if (billRows.length > 0) {
            const { invoiceNo, purch_branchId } = billRows[0];
            const [btRows] = await conn.execute(
                `SELECT * FROM tbl_branch_transfer WHERE debit_note_no = ? AND lnstitute_branch_id = ? AND status <> 0 LIMIT 1`,
                [invoiceNo, purch_branchId]
            );

            if (btRows.length > 0) {
                const bt = btRows[0];
                if (bt.chassis_no) {
                    const [srcItems] = await conn.execute(
                        `SELECT pi.purchaseItemId, pi.product_id
                         FROM purchaseitem pi
                         JOIN purchaseitembill pb ON pi.purchaseItemBillId = pb.purchaseItemBillId
                         WHERE pi.chassis_no = ? AND pi.item_status = 'Transfered' AND pb.purch_branchId = ?
                         ORDER BY pi.purchaseItemId DESC
                         LIMIT 1`,
                        [bt.chassis_no, bt.ic_branch]
                    );

                    if (srcItems.length > 0) {
                        await conn.execute(
                            `UPDATE purchaseitem SET item_status = 'Available' WHERE purchaseItemId = ?`,
                            [srcItems[0].purchaseItemId]
                        );
                        if (srcItems[0].product_id) {
                            await updateStockQuantity(conn, srcItems[0].product_id, bt.ic_branch, 1);
                        }
                    }
                }
                await conn.execute(`UPDATE tbl_branch_transfer SET status = 0 WHERE lc_id = ?`, [bt.lc_id]);
            }
        }

        await conn.commit();
        res.json({ success: true, message: 'Purchase invoice deleted successfully.' });

    } catch (err) {
        await conn.rollback();
        console.error('deletePurchaseInvoice error:', err);
        res.status(500).json({ success: false, message: 'Failed to delete purchase invoice', error: err.message });
    } finally {
        conn.release();
    }
};

module.exports = {
    listPurchaseInvoices,
    getPurchaseInvoice,
    savePurchaseInvoice,
    createPurchasePdf,
    createPurchasePdfByNo,
    getModelColors,
    getPurchaseInvoiceByNo,
    updatePurchaseInvoice,
    deletePurchaseInvoice
};
