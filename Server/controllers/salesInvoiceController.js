const db = require('../config/db');
const { updateStockQuantity } = require('../utils/stockUtils');
const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');

function numberToWords(num) {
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

function padSerial(n) { return String(n).padStart(5, '0'); }
async function getNextNo(branchId) {
    const year = new Date().getFullYear().toString();
    const [rows] = await db.execute('SELECT MAX(inv_no) as last_no FROM tbl_invoice_labour WHERE inv_branch = ?', [branchId]);
    const lastNo = rows[0].last_no;
    if (!lastNo) return `CI${year}${branchId}${padSerial(1)}`;
    const lastSerial = parseInt(lastNo.slice(-5), 10) || 0;
    const lastYear = lastNo.substring(2, 6);
    return `CI${year}${branchId}${padSerial(lastYear === year ? lastSerial + 1 : 1)}`;
}

const getNextInvoiceNo = async (req, res) => {
    let branchId = req.query.branchId;

    // Enforce branch scoping for non-admins (role 2)
    if (req.user && req.user.role == 2) {
        branchId = req.user.branch_id;
    }

    if (!branchId) {
        return res.status(400).json({
            success: false,
            message: 'Branch ID is required'
        });
    }

    try {
        const currentYear = new Date().getFullYear();

        // 🔹 Fetch branch_id from tbl_branch
        const [branchRows] = await db.execute(
            `SELECT branch_id FROM tbl_branch WHERE b_id = ?`,
            [branchId]
        );

        let brand_id = branchId;
        if (branchRows.length > 0 && branchRows[0].branch_id) {
            brand_id = branchRows[0].branch_id;
        }

        const prefix = `VSI${currentYear}${brand_id}`;

        // 🔹 Fetch last invoice matching the new prefix
        const [rows] = await db.execute(
            `
            SELECT inv_no
            FROM tbl_invoice_labour
            WHERE inv_branch = ?
              AND inv_no LIKE ?
            ORDER BY inv_id DESC
            LIMIT 1
            `,
            [branchId, `${prefix}%`]
        );

        let nextRunningNumber = 1;
        let padLength = 6; // Default standard length

        if (rows.length > 0 && rows[0].inv_no) {
            const lastInvoiceNo = rows[0].inv_no;
            console.log("Max invoice no fetched from DB:", lastInvoiceNo);

            // Dynamically strip the prefix to get the pure serial number
            const serialStr = lastInvoiceNo.substring(prefix.length);
            const lastNumber = parseInt(serialStr, 10);
            
            if (!isNaN(lastNumber)) {
                nextRunningNumber = lastNumber + 1;
                // Measure the length of the existing serial to maintain formatting
                padLength = serialStr.length > 0 ? serialStr.length : 6;
            }
        } else {
            console.log("No previous invoice found for prefix:", prefix);
        }

        const formattedRunningNumber = nextRunningNumber
            .toString()
            .padStart(padLength, '0');

        const newInvoiceNumber = `${prefix}${formattedRunningNumber}`;
        console.log("Generated new invoice no:", newInvoiceNumber);

        return res.json({
            success: true,
            invoiceNo: newInvoiceNumber
        });

    } catch (error) {
        console.error('getNextInvoiceFromProformaNumber error:', error);
        return res.status(500).json({
            success: false,
            message: 'Failed to generate invoice number'
        });
    }
};

const getAllLabourCodes = async (req, res) => {
    try {
        const [rows] = await db.execute('SELECT labour_id, labour_title, labour_code, sale_price, cgst, sgst, cess, total_price FROM tbl_labour_code ORDER BY labour_title');
        res.json({ success: true, data: rows });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Failed to fetch labour codes' });
    }
};

const getLabourDetails = async (req, res) => {
    try {
        const [rows] = await db.execute('SELECT * FROM tbl_labour_code WHERE labour_id = ?', [req.params.labourId]);
        if (!rows.length) return res.status(404).json({ success: false, message: 'Labour not found' });
        res.json({ success: true, data: rows[0] });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Failed to fetch labour details' });
    }
};

const getLabourByCode = async (req, res) => {
    try {
        const [rows] = await db.execute('SELECT * FROM tbl_labour_code WHERE labour_code = ?', [req.params.code]);
        if (!rows.length) return res.status(404).json({ success: false, message: 'Labour code not found' });
        res.json({ success: true, data: rows[0] });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Failed to fetch labour details by code' });
    }
};

const getChassisRecords = async (req, res) => {
    let branchId = req.query.branchId || null;

    // Enforce branch scoping for non-admins (role 2)
    if (req.user && req.user.role == 2) {
        branchId = req.user.branch_id;
    }
    try {
        let sql = `
            SELECT 
                pi.chassis_no AS inv_chassis,
                pi.engine_no AS in_engine,
                pi.materialName AS inv_vehicle,
                pi.materialsId AS materialsId,
                pi.color_id AS color_id,
                pi.product_id AS product_id,
                tm.mod_code AS inv_color_code,
                tlc.labour_id AS inv_product_id,
                tlc.labour_code AS labour_code,
                pi.item_hsn_code AS inv_hsncode,
                tlc.sale_price AS basic_amount,
                0 AS discount_amount,
                0 AS taxable_amount,
                tlc.sgst AS labour_sgst,
                tlc.cgst AS labour_cgst,
                tlc.cess AS labour_cess,
                0 AS inv_total,
                pb.purch_branchId AS inv_branch,
                pb.pucha_vendorName AS inv_cus,
                tlc.id_tax_slab AS id_tax_slab
            FROM purchaseitem pi
            INNER JOIN purchaseitembill pb ON pi.purchaseItemBillId = pb.purchaseItemBillId
            INNER JOIN tbl_labour_code tlc ON pi.product_id = tlc.labour_id
            INNER JOIN tbl_model tm ON pi.color_id = tm.model_id
            WHERE pi.chassis_no IS NOT NULL 
              AND TRIM(pi.chassis_no) <> ''
              AND pi.item_status = 'Available'
        `;
        const params = [];

        if (branchId) {
            sql += ' AND pb.purch_branchId = ?';
            params.push(branchId);
        }

        sql += ' ORDER BY inv_id DESC';
        const [rows] = params.length ? await db.execute(sql, params) : await db.execute(sql);

        // Keep only latest row for each chassis and normalize keys used by frontend.
        const byChassis = new Map();
        for (const r of rows || []) {
            const key = (r?.inv_chassis || '').toString().trim().toLowerCase();
            if (!key) continue;
            if (!byChassis.has(key)) byChassis.set(key, r);
        }

        const data = Array.from(byChassis.values()).map((r) => ({
            ...r,
            inv_id: r.inv_id,
            inv_no: r.inv_no || '',
            inv_branch: r.inv_branch ?? null,
            inv_inv_date: r.inv_inv_date || r.inv_date || null,
            inv_chassis: (r.inv_chassis || '').toString().trim(),
            in_engine: r.in_engine || r.inv_engine_no || '',
            inv_vehicle: r.inv_vehicle || r.vehicle || '',
            inv_vehicle_code: r.materialsId || r.inv_vehicle_code || r.inv_product_id || '',
            inv_product_id: r.product_id || r.inv_product_id || '',
            inv_color: r.inv_color || r.color_name || '',
            inv_color_code: r.color_id || r.inv_color_code || '',
            inv_hypothication: r.inv_hypothication || '',
            inv_hsncode: r.inv_hsncode || r.hsn_code || '',
            inv_basic_amt: r.inv_basic_amt ?? r.basic_amount ?? 0,
            inv_discount_amt: r.inv_discount_amt ?? r.discount_amount ?? 0,
            inv_taxable_amt: r.inv_taxable_amt ?? r.taxable_amount ?? 0,
            inv_sgst: r.inv_sgst ?? r.sgst ?? 0,
            inv_cgst: r.inv_cgst ?? r.cgst ?? 0,
            inv_cess: r.inv_cess ?? r.cess ?? 0,
            inv_total: r.inv_total ?? 0,
            inv_total_amount: r.inv_total_amount ?? r.inv_total ?? 0,
            inv_gstin: r.inv_gstin || '',
            inv_advisername: r.inv_advisername || '',
            inv_cus: r.inv_cus || '',
            // Labour tax data from tbl_labour_code (for Auto tax calculation)
            labour_code: r.labour_code || '',
            labour_sale_price: r.basic_amount ?? 0,
            labour_cgst: r.labour_cgst ?? 0,
            labour_sgst: r.labour_sgst ?? 0,
            labour_cess: r.labour_cess ?? 0,
            id_tax_slab: r.id_tax_slab
        }));

        res.json({ success: true, data });
    } catch (err) {
        console.error('getChassisRecords error:', err);
        res.status(500).json({ success: false, message: 'Failed to fetch chassis records' });
    }
};

const getHypothecationOptions = async (_req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT icompany_name
             FROM tbl_insurance_company
             WHERE TRIM(COALESCE(icompany_name, '')) <> ''
             ORDER BY icompany_name`
        );
        res.json({ success: true, data: rows });
    } catch (err) {
        console.error('getHypothecationOptions error:', err);
        res.status(500).json({ success: false, message: 'Failed to fetch hypothecation options' });
    }
};

const listInvoices = async (req, res) => {
    let branchId = req.query.branchId || null;

    // Enforce branch scoping for non-admins (role 2)
    if (req.user && req.user.role == 2) {
        branchId = req.user.branch_id;
    }

    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 25);
    const search = (req.query.search || '').trim();
    const offset = (page - 1) * limit;

    try {
        let conditions = ["tbl_invoice_labour.inv_type != 'Purchase'", "tbl_invoice_labour.status = 1"];
        let params = [];

        if (branchId) {
            conditions.push('tbl_invoice_labour.inv_branch = ?');
            params.push(branchId);
        }
        if (search) {
            conditions.push('(inv_no LIKE ? OR inv_cus LIKE ? OR inv_chassis LIKE ? OR inv_vehicle LIKE ?)');
            params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
        }

        const where = 'WHERE ' + conditions.join(' AND ');

        const mainSql = `SELECT
                tbl_invoice_labour.inv_id,
                tbl_invoice_labour.inv_no,
                tbl_invoice_labour.inv_inv_date,
                tbl_invoice_labour.inv_cus,
                tbl_invoice_labour.inv_cus_addres,
                tbl_invoice_labour.inv_pincode,
                tbl_invoice_labour.inv_pho,
                tbl_invoice_labour.inv_hypothication,
                tbl_invoice_labour.inv_chassis,
                tbl_invoice_labour.in_engine,
                tbl_invoice_labour.inv_vehicle,
                tbl_invoice_labour.inv_vehicle_code,
                tbl_invoice_labour.inv_color,
                tbl_invoice_labour.inv_hsncode,
                tbl_invoice_labour.inv_basic_amt,
                tbl_invoice_labour.inv_discount_amt,
                tbl_invoice_labour.inv_taxable_amt,
                tbl_invoice_labour.inv_sgst,
                tbl_invoice_labour.inv_cgst,
                tbl_invoice_labour.inv_cess,
                tbl_invoice_labour.inv_total,
                tbl_invoice_labour.inv_gstin,
                tbl_invoice_labour.inv_advisername,
                tbl_invoice_labour.inv_type,
                tbl_invoice_labour.status,
                tbl_branch.branch_name
             FROM tbl_invoice_labour
             LEFT JOIN tbl_branch ON tbl_branch.b_id = tbl_invoice_labour.inv_branch
             ${where}
             ORDER BY inv_id DESC
             LIMIT ${limit} OFFSET ${offset}`;

        const countSql = `SELECT COUNT(*) as total
             FROM tbl_invoice_labour
             ${where}`;

        const [rows] = params.length ? await db.execute(mainSql, params) : await db.execute(mainSql);
        const [countRows] = params.length ? await db.execute(countSql, params) : await db.execute(countSql);

        res.json({ success: true, data: rows, total: countRows[0].total, page, limit });

    } catch (err) {
        console.error('listInvoices error:', err.message || err);
        res.status(500).json({ success: false, message: 'Failed to fetch invoices' });
    }
};

const createSalesPdf = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT inv.*, b.branch_name, b.branch_address, b.branch_ph, b.branch_gstin, b.logo_id
             FROM tbl_invoice_labour inv
             LEFT JOIN tbl_branch b ON b.b_id = inv.inv_branch
             WHERE inv.inv_id = ?`, [req.params.id]
        );

        if (!records.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        const data = records[0];

        const [brandRows] = await db.execute('SELECT brand_name, brand_title, brand_address, brand_state_code FROM tbl_brand_config WHERE brand_status = 1 LIMIT 1');
        const activeBrand = (brandRows && brandRows.length > 0) ? String(brandRows[0].brand_name).toLowerCase().trim() : 'ktm';
        const brandTitle = (brandRows && brandRows.length > 0 && brandRows[0].brand_title) ? brandRows[0].brand_title : 'SARATHY BIKES PVT LTD';
        const brandAddress = (brandRows && brandRows.length > 0 && brandRows[0].brand_address) ? brandRows[0].brand_address : 'Sarathy Bajaj Pallimukku Kollam Kerala State';
        const brandStateCode = (brandRows && brandRows.length > 0 && brandRows[0].brand_state_code) ? brandRows[0].brand_state_code : 'Code: 32 Kerala [State Code :32]';

        let logoFileName = 'KtmLogo.png';
        if (activeBrand === 'bajaj') {
            logoFileName = 'BajajLogo.png';
        }
        let dynamicLogoPath = path.join(__dirname, '../public', logoFileName);

        if (data.logo_id) {
            const [logoRows] = await db.execute('SELECT logo_url FROM logo_master WHERE logo_id = ? AND is_active = 1', [data.logo_id]);
            if (logoRows && logoRows.length > 0) {
                const fetchedLogoPath = path.join(__dirname, '../public', logoRows[0].logo_url);
                if (fs.existsSync(fetchedLogoPath)) {
                    dynamicLogoPath = fetchedLogoPath;
                }
            }
        }

        const items = [{
            model: data.inv_vehicle_code || '',
            desc: data.inv_vehicle || '',
            hsn: data.inv_hsncode || '',
            rate: parseFloat(data.inv_basic_amt || 0),
            disc: parseFloat(data.inv_discount_amt || 0),
            taxable: parseFloat(data.inv_taxable_amt || 0),
            sgst: parseFloat(data.inv_sgst || 0),
            cgst: parseFloat(data.inv_cgst || 0),
            cess: parseFloat(data.inv_cess || 0),
            amount: parseFloat(data.inv_total || 0)
        }];

        const doc = new PDFDocument({ margin: 30, size: 'A4', bufferPages: true });
        let filename = `Sales_${data.inv_no}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        doc.pipe(res);

        const col = {
            sl: 40, model: 75, desc: 130, rate: 210, qty: 260, disc: 290, taxable: 340, sgst: 390, cgst: 460, cess: 510, amt: 535, end: 575
        };

        const drawHeaders = (isFirstPage) => {
            if (isFirstPage) {
                // --- Header Section ---
                doc.font('Times-Bold').fontSize(7.5).text('Branch Address:', 40, 30);
                doc.font('Times-Bold').fontSize(8.5).text(data.branch_name || '', 40, 42);

                const branchAddr = data.branch_address ? data.branch_address.replace(/\r/g, '') : '';
                const branchAddrH = doc.heightOfString(branchAddr, { width: 220, size: 7 });
                doc.font('Times-Roman').fontSize(7).text(branchAddr, 40, 54, { width: 220, lineGap: -1 });

                let currentY = 54 + branchAddrH + 2;
                doc.text(`PH : ${data.branch_ph || ''}`, 40, currentY);
                currentY += 10;

                doc.font('Times-Bold').fontSize(10).text(brandTitle, 30, 30, { width: 535, align: 'center' });
                doc.font('Times-Roman').fontSize(7.5).text(`${brandAddress}\n${brandStateCode}`, 30, 42, { width: 535, align: 'center' });

                // Render dynamic logo according to active brand
                if (fs.existsSync(dynamicLogoPath)) {
                    doc.image(dynamicLogoPath, 460, 20, { width: 100 });
                } else {
                    doc.fontSize(25).font('Times-Bold').text(activeBrand.toUpperCase(), 450, 30, { width: 125, align: 'right' });
                }

                doc.font('Times-Bold').fontSize(7.5).text(`GSTIN:`, 40, 105);
                doc.font('Times-Bold').fontSize(9).text(data.branch_gstin || '32ABECS8915L1Z0', 40, 116);

                doc.fontSize(16).font('Times-Bold').text('TAX INVOICE', 30, 105, { width: 535, align: 'center' });

                doc.moveTo(40, 130).lineTo(575, 130).lineWidth(1).stroke();

                // --- Details Section ---
                let detailY = 140;
                const fieldX1 = 40, fieldX2 = 120, fieldX3 = 390, fieldX4 = 475;
                doc.font('Times-Bold').fontSize(7.5);

                const drawFieldRow = (label1, val1, label2, val2, y, bold1 = false, bold2 = false) => {
                    doc.font('Times-Bold').text(label1, fieldX1, y);
                    doc.text(':', fieldX2 - 10, y);
                    doc.font(bold1 ? 'Times-Bold' : 'Times-Roman').text(val1 || '', fieldX2, y, { width: 250 });

                    doc.font('Times-Bold').text(label2, fieldX3, y);
                    doc.text(':', fieldX4 - 10, y);
                    doc.font(bold2 ? 'Times-Bold' : 'Times-Roman').text(val2 || '', fieldX4, y, { width: 100 });
                };

                drawFieldRow('Invoice No.', data.inv_no, 'CDMS No', data.inv_cdms_no || '', detailY, true, false);
                detailY += 12;
                drawFieldRow('Invoice Date', data.inv_inv_date ? new Date(data.inv_inv_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', 'Receipt No.', data.inv_receipt_no || '', detailY);
                detailY += 12;

                doc.font('Times-Bold').text('Billed TO', fieldX1, detailY);
                doc.text(':', fieldX2 - 10, detailY);
                doc.font('Times-Bold').text(data.inv_cus || '', fieldX2, detailY);

                doc.font('Times-Bold').text('Registration', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                doc.font('Times-Roman').text(data.inv_regn || 'KOLLAM', fieldX4, detailY);

                detailY += 12;
                doc.font('Times-Roman').text(`Mobile : ${data.inv_pho || ''}`, fieldX2, detailY);
                doc.font('Times-Bold').text('Sale Date', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                doc.font('Times-Roman').text(data.inv_inv_date ? new Date(data.inv_inv_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', fieldX4, detailY);

                detailY += 12;
                const cleanAddr = (data.inv_cus_addres || '').replace(/\r/g, '');
                const billedAddr = `${cleanAddr}\nPincode : ${data.inv_pincode || ''}\nKerala[State Code :32] INDIA`;
                const billedAddrH = doc.heightOfString(billedAddr, { width: 250, size: 7.5 });
                doc.font('Times-Roman').text(billedAddr, fieldX2, detailY, { width: 250 });

                // Right side fields continue while address is drawing
                doc.font('Times-Bold').text('Hypothecation', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                const hypValue = data.inv_hypothication || 'BAJAJ FINANCE LTD';
                doc.font('Times-Bold').text(hypValue, fieldX4, detailY, { width: 100 });

                const hypH = doc.heightOfString(hypValue, { width: 100, size: 7.5 });
                let rightY = detailY + Math.max(12, hypH);
                if (data.inv_place) {
                    doc.font('Times-Roman').text(data.inv_place, fieldX4, rightY, { width: 100 });
                    const placeH = doc.heightOfString(data.inv_place, { width: 100, size: 7.5 });
                    rightY += Math.max(12, placeH);
                }

                doc.font('Times-Bold').text('Fin Dues', fieldX3, rightY);
                doc.text(':', fieldX4 - 10, rightY);
                doc.font('Times-Roman').text(data.inv_finance_dues || '', fieldX4, rightY);
                rightY += 12;

                doc.font('Times-Bold').text('Chassis No.', fieldX3, rightY);
                doc.text(':', fieldX4 - 10, rightY);
                doc.font('Times-Bold').text(data.inv_chassis || '', fieldX4, rightY);
                rightY += 12;

                detailY = Math.max(detailY + billedAddrH + 4, rightY);

                drawFieldRow('Father/Husband', data.inv_cus_father_hus || '', 'Engine No.', data.in_engine || '', detailY, false, true);
                detailY += 12;
                drawFieldRow('Mobile No.', data.inv_pho || '', 'Color', data.inv_color || '', detailY);
                detailY += 12;
                drawFieldRow('Executive Name', data.inv_advisername || '', '', '', detailY, true);
                detailY += 12;
                drawFieldRow('Invoice Type', data.inv_type || '01', '', '', detailY);
                detailY += 12;
                drawFieldRow('Customer GSTIN', data.inv_gstin || '', '', '', detailY);

                detailY += 18;
                doc.moveTo(40, detailY).lineTo(575, detailY).lineWidth(1).stroke();
                return detailY + 10;
            } else {
                return 40;
            }
        };

        const drawTableLines = (y, height) => {
            doc.rect(col.sl, y, col.end - col.sl, height).lineWidth(0.5).stroke();
            doc.moveTo(col.model, y).lineTo(col.model, y + height).stroke();
            doc.moveTo(col.desc, y).lineTo(col.desc, y + height).stroke();
            doc.moveTo(col.rate, y).lineTo(col.rate, y + height).stroke();
            doc.moveTo(col.qty, y).lineTo(col.qty, y + height).stroke();
            doc.moveTo(col.disc, y).lineTo(col.disc, y + height).stroke();
            doc.moveTo(col.taxable, y).lineTo(col.taxable, y + height).stroke();
            doc.moveTo(col.sgst, y).lineTo(col.sgst, y + height).stroke();
            doc.moveTo(col.cgst, y).lineTo(col.cgst, y + height).stroke();
            doc.moveTo(col.cess, y).lineTo(col.cess, y + height).stroke();
            doc.moveTo(col.amt, y).lineTo(col.amt, y + height).stroke();
        };

        const drawTableHeader = (y) => {
            doc.font('Times-Bold').fontSize(7);
            const h = 30;
            doc.rect(col.sl, y, col.end - col.sl, h).lineWidth(1).stroke();

            doc.text('SL.No.', col.sl + 2, y + 10);
            doc.text('Model', col.model + 2, y + 10);
            doc.text('DESCRIPTION', col.desc + 2, y + 10);
            doc.text('RATE', col.rate + 2, y + 10);
            doc.text('QTY', col.qty + 2, y + 10);
            doc.text('DISC', col.disc + 2, y + 10);
            doc.text('TAXABLE\nAMOUNT', col.taxable + 2, y + 5);
            doc.text('SGST/\nUTGST', col.sgst + 2, y + 5);
            doc.text('CGST', col.cgst + 2, y + 10);
            doc.text('CESS', col.cess + 2, y + 10);
            doc.text('AMOUNT', col.amt + 2, y + 10);

            doc.moveTo(col.model, y).lineTo(col.model, y + h).stroke();
            doc.moveTo(col.desc, y).lineTo(col.desc, y + h).stroke();
            doc.moveTo(col.rate, y).lineTo(col.rate, y + h).stroke();
            doc.moveTo(col.qty, y).lineTo(col.qty, y + h).stroke();
            doc.moveTo(col.disc, y).lineTo(col.disc, y + h).stroke();
            doc.moveTo(col.taxable, y).lineTo(col.taxable, y + h).stroke();
            doc.moveTo(col.sgst, y).lineTo(col.sgst, y + h).stroke();
            doc.moveTo(col.cgst, y).lineTo(col.cgst, y + h).stroke();
            doc.moveTo(col.cess, y).lineTo(col.cess, y + h).stroke();
            doc.moveTo(col.amt, y).lineTo(col.amt, y + h).stroke();
            return y + h;
        };

        let currentY = drawHeaders(true);
        currentY = drawTableHeader(currentY);

        doc.font('Times-Roman').fontSize(7.5);
        items.forEach((item, idx) => {
            const desc = item.hsn ? `${item.desc || ''} / ${item.hsn}` : (item.desc || '');
            const descH = doc.heightOfString(desc, { width: col.rate - col.desc - 4, size: 7.5 });
            let rowH = Math.max(25, descH + 10);

            if (currentY + rowH > 750) {
                doc.addPage();
                currentY = drawTableHeader(40);
                doc.font('Times-Roman').fontSize(7.5);
            }
            drawTableLines(currentY, rowH);
            doc.text(idx + 1, col.sl + 5, currentY + 7);
            doc.text(item.model || '', col.model + 2, currentY + 7);
            doc.text(desc, col.desc + 2, currentY + 7, { width: col.rate - col.desc - 4 });
            doc.text(item.rate.toFixed(0), col.rate, currentY + 7, { width: col.qty - col.rate - 2, align: 'right' });
            doc.text('1', col.qty, currentY + 7, { width: col.disc - col.qty - 2, align: 'right' });
            doc.text(item.disc.toFixed(2), col.disc, currentY + 7, { width: col.taxable - col.disc - 2, align: 'right' });
            doc.text(item.taxable.toFixed(0), col.taxable, currentY + 7, { width: col.sgst - col.taxable - 2, align: 'right' });
            doc.text(item.sgst.toFixed(2), col.sgst, currentY + 7, { width: col.cgst - col.sgst - 2, align: 'right' });
            doc.text(item.cgst.toFixed(2), col.cgst, currentY + 7, { width: col.cess - col.cgst - 2, align: 'right' });
            doc.text(item.cess.toFixed(0), col.cess, currentY + 7, { width: col.amt - col.cess - 2, align: 'right' });
            doc.text(item.amount.toFixed(2), col.amt, currentY + 7, { width: col.end - col.amt - 2, align: 'right' });
            currentY += rowH;
        });

        // --- Totals Section ---
        if (currentY + 120 > 750) {
            doc.addPage();
            currentY = 40;
        }

        doc.font('Times-Bold').fontSize(7.5);
        doc.rect(col.sl, currentY, col.end - col.sl, 12).lineWidth(1).stroke();
        doc.text('TOTAL', col.qty, currentY + 3);

        let totalDisc = items.reduce((a, b) => a + b.disc, 0);
        let totalTaxable = items.reduce((a, b) => a + b.taxable, 0);
        let totalSGST = items.reduce((a, b) => a + b.sgst, 0);
        let totalCGST = items.reduce((a, b) => a + b.cgst, 0);
        let totalCess = items.reduce((a, b) => a + b.cess, 0);
        let totalAmount = items.reduce((a, b) => a + b.amount, 0);

        doc.text(totalDisc.toFixed(2), col.disc, currentY + 3, { width: col.taxable - col.disc - 2, align: 'right' });
        doc.text(totalTaxable.toFixed(0), col.taxable, currentY + 3, { width: col.sgst - col.taxable - 2, align: 'right' });
        doc.text(totalSGST.toFixed(2), col.sgst, currentY + 3, { width: col.cgst - col.sgst - 2, align: 'right' });
        doc.text(totalCGST.toFixed(2), col.cgst, currentY + 3, { width: col.cess - col.cgst - 2, align: 'right' });
        doc.text(totalCess.toFixed(0), col.cess, currentY + 3, { width: col.amt - col.cess - 2, align: 'right' });
        doc.text(totalAmount.toFixed(2), col.amt, currentY + 3, { width: col.end - col.amt - 2, align: 'right' });

        doc.moveTo(col.disc, currentY).lineTo(col.disc, currentY + 12).stroke();
        doc.moveTo(col.taxable, currentY).lineTo(col.taxable, currentY + 12).stroke();
        doc.moveTo(col.sgst, currentY).lineTo(col.sgst, currentY + 12).stroke();
        doc.moveTo(col.cgst, currentY).lineTo(col.cgst, currentY + 12).stroke();
        doc.moveTo(col.cess, currentY).lineTo(col.cess, currentY + 12).stroke();
        doc.moveTo(col.amt, currentY).lineTo(col.amt, currentY + 12).stroke();

        currentY += 12;
        const subtotal = totalAmount;
        const roundedGrandTotal = Math.round(subtotal);
        const roundOff = (roundedGrandTotal - subtotal).toFixed(2);

        const drawSummaryRow = (label, value, y) => {
            doc.rect(col.taxable, y, col.amt - col.taxable, 12).lineWidth(0.5).stroke();
            doc.rect(col.amt, y, col.end - col.amt, 12).lineWidth(0.5).stroke();
            doc.font('Times-Bold').text(label, col.taxable + 2, y + 3);
            doc.font('Times-Roman').text(parseFloat(value || 0).toFixed(2), col.amt, y + 3, { width: col.end - col.amt - 2, align: 'right' });
        };

        drawSummaryRow('Round Off', roundOff, currentY);
        currentY += 12;
        doc.rect(col.taxable, currentY, col.amt - col.taxable, 12).lineWidth(1).stroke();
        doc.rect(col.amt, currentY, col.end - col.amt, 12).lineWidth(1).stroke();
        doc.font('Times-Bold').text('Total Amount', col.taxable + 2, currentY + 3);
        doc.text(parseFloat(roundedGrandTotal).toFixed(2), col.amt, currentY + 3, { width: col.end - col.amt - 2, align: 'right' });

        currentY += 15;
        // Amount in words
        const leftWidth = 130;
        const rightWidth = col.end - col.sl - leftWidth;
        doc.rect(col.sl, currentY, leftWidth, 25).lineWidth(1).stroke();
        doc.rect(col.sl + leftWidth, currentY, rightWidth, 25).lineWidth(1).stroke();
        doc.font('Times-Bold').fontSize(9).text('AMOUNT IN WORDS', col.sl + 5, currentY + 8);
        doc.font('Times-Bold').fontSize(9.5).text(`RS: ${numberToWords(roundedGrandTotal)}`, col.sl + leftWidth + 5, currentY + 8, { width: rightWidth - 10 });

        currentY += 30;
        doc.font('Times-Bold').fontSize(8.5).text('Tax amount payable on reverse charges (in Rs.) : Nil', col.sl, currentY);

        currentY += 60;
        doc.font('Times-Roman').text('Sign of Customer Or His Agent', col.sl, currentY);
        doc.font('Times-Bold').text(brandTitle, col.end - 150, currentY, { width: 150, align: 'center' });
        doc.font('Times-Bold').fontSize(8.5).text('Authorised Signatory', col.end - 150, currentY + 12, { width: 150, align: 'center' });

        doc.moveTo(col.sl, currentY + 35).lineTo(col.end, currentY + 35).dash(2, { space: 2 }).stroke().undash();

        // Footer & Page numbers
        const totalPages = doc.bufferedPageRange().count;
        for (let i = 0; i < totalPages; i++) {
            doc.switchToPage(i);
            const now = new Date();
            const printedText = `Printed On: ${now.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', month: 'long', day: 'numeric', year: 'numeric' })}, ${now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).toLowerCase()}`;
            const pageText = `Page ${i + 1}/${totalPages}`;

            // Draw at Y=810 (safe within margin) with lineBreak: false to stay on page
            doc.font('Times-Roman').fontSize(7.5)
                .text(printedText, col.sl, 810, { lineBreak: false });
            doc.text(pageText, col.end - 50, 810, { lineBreak: false });
        }

        doc.end();

    } catch (err) {
        console.error('Sales PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Sales PDF' });
    }
};

const createSalesLetterPdf = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT inv.*, lc.*, b.branch_name, b.branch_address, b.branch_ph, pi.p_date
             FROM tbl_invoice_labour inv
             LEFT JOIN tbl_labour_code lc ON lc.labour_code = inv.inv_vehicle_code
             LEFT JOIN tbl_branch b ON b.b_id = inv.inv_branch
             LEFT JOIN purchaseitem pi on pi.chassis_no = inv.inv_chassis
             WHERE inv.inv_id = ?`, [req.params.id]
        );

        if (!records.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        const data = records[0];

        const [brandRows] = await db.execute('SELECT brand_title, brand_address FROM tbl_brand_config WHERE brand_status = 1 LIMIT 1');
        const brandTitle = (brandRows && brandRows.length > 0 && brandRows[0].brand_title) ? brandRows[0].brand_title : 'SARATHY MOTORS';
        const brandAddress = (brandRows && brandRows.length > 0 && brandRows[0].brand_address) ? brandRows[0].brand_address : 'Sarathy Bajaj\nPallimukku\nKollam-10\nKerala';

        const doc = new PDFDocument({ margin: 30, size: 'A4', bufferPages: true });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="SalesLetter_${data.inv_no}.pdf"`);
        doc.pipe(res);

        // --- Header ---
        doc.font('Times-Bold').fontSize(9.5).text(brandTitle, 40, 40);
        doc.font('Times-Roman').fontSize(9.5).text(brandAddress, 40, 52, { width: 300 });

        doc.font('Times-Bold').fontSize(11).text('FORM 21', 400, 40, { width: 150, align: 'right' });
        doc.fontSize(12).text('SALES CERTIFICATE', 400, 52, { width: 150, align: 'right' });
        doc.fontSize(12).text('rule 47 (a) & (b)', 400, 64, { width: 150, align: 'right' });

        let currentY = 150;
        doc.font('Times-Roman').fontSize(10.5).text('Certified that ', 40, currentY, { continued: true });
        doc.font('Times-Bold').text((data.inv_vehicle || '') + ' ', { continued: true });
        doc.font('Times-Roman').text('has been delivered by us ', { continued: true });
        doc.font('Times-Bold').text((data.inv_cus || '') + '  ', { continued: true });
        doc.font('Times-Roman').text('on ', { continued: true });
        doc.font('Times-Bold').text(data.inv_inv_date ? new Date(data.inv_inv_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '');

        currentY += 25;
        const fieldX1 = 40, fieldX2 = 120;
        const drawField = (label, val, y, isBold = false) => {
            doc.font('Times-Bold').fontSize(9.5).text(label, fieldX1, y);
            doc.text(':', fieldX2 - 10, y);
            doc.font(isBold ? 'Times-Bold' : 'Times-Roman').text(val || '', fieldX2, y, { width: 350 });
        };

        drawField('Sale Letter No.', data.inv_no, currentY); currentY += 12;
        drawField('Invoice Date', data.inv_inv_date ? new Date(data.inv_inv_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', currentY); currentY += 12;
        drawField('Name of the Buyer', data.inv_cus || '', currentY, true); currentY += 10;

        const buyerAddr = `Mobile : ${data.inv_pho || ''}\n${(data.inv_cus_addres || '').replace(/\r?\n|\r/g, ' ')}\n${data.inv_place || ''} ${data.inv_pincode || ''}\nKerala[State Code :32] INDIA`;
        doc.font('Times-Roman').fontSize(9.5).text(buyerAddr, fieldX2, currentY, { width: 350 });
        currentY += doc.heightOfString(buyerAddr, { width: 350 }) + 5;

        drawField('Father/Husband', data.inv_cus_father_hus || '', currentY, true); currentY += 12;
        drawField('Mobile No.', data.inv_pho || '', currentY); currentY += 12;
        drawField('Hypothication', data.inv_hypothication || 'BAJAJ FINANCE LTD', currentY, true); currentY += 15;

        doc.font('Times-Bold').fontSize(11).text('The Details of vehicle are given below:-', 40, currentY);
        currentY += 20;

        const specX1 = 40, specX2 = 60, specX3 = 180, specX4 = 230, specX5 = 260;
        const drawSpec = (idx, label, val, y, isBoldVal = false) => {
            doc.font('Times-Roman').fontSize(10.5).text(`${idx}.`, specX1, y);
            doc.text(label, specX2, y);
            doc.text(':-', specX4 - 10, y);
            doc.font(isBoldVal ? 'Times-Bold' : 'Times-Roman').text(val || '', specX5, y, { width: 250 });
            return y + Math.max(12, doc.heightOfString(val || '', { width: 250 }));
        };

        currentY = drawSpec(1, 'Class of Vehicle', data.repair_type || 'MOTORCYCLE WITH GEAR', currentY, true);
        currentY = drawSpec(2, 'Makers Name', 'Bajaj Auto Ltd', currentY, true);
        currentY = drawSpec(3, 'Chassis Number', data.inv_chassis || '', currentY, true);
        currentY = drawSpec(4, 'Engine Number', data.in_engine || '', currentY, true);
        currentY = drawSpec(5, 'Horse Power', data.hp || '14.49 PS @ 9250 rpm', currentY);
        currentY = drawSpec(6, 'Cubic Capacity', data.cc || '124.71', currentY);
        currentY = drawSpec(7, 'Fuel Used', data.fuel || 'PETROL', currentY);
        currentY = drawSpec(8, 'No.of Cylinderes', data.no_of_cylider || '1', currentY);
        currentY = drawSpec(9, 'Seating Capacity( incl Driver)', data.seat_capacity || '1+1', currentY);
        currentY = drawSpec(10, 'Unladen Weight (Dry Weight)', data.ul_weight ? `${data.ul_weight}` : ' ', currentY);
        currentY = drawSpec(11, 'Color/Colours of the Body', data.inv_color || '', currentY);
        currentY = drawSpec(12, 'Gross Vehicle Weight', data.r_weight ? `${data.r_weight}` : ' ', currentY);
        currentY = drawSpec(13, 'Type of Body', data.tbody || 'Solo with Pillion', currentY);
        currentY = drawSpec(14, 'Manufacturing Date', data.p_date ? new Date(data.p_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', currentY);

        currentY += 40;
        doc.font('Times-Roman').fontSize(9.5);
        doc.text('Sign of Customer Or His Agent', 40, currentY);
        doc.font('Times-Bold').text(brandTitle, 450, currentY, { width: 120, align: 'center' });
        doc.text('Authorised Signatory', 450, currentY + 12, { width: 120, align: 'center' });

        doc.moveTo(40, currentY + 35).lineTo(550, currentY + 35).dash(2, { space: 2 }).stroke().undash();

        const totalPages = doc.bufferedPageRange().count;
        for (let i = 0; i < totalPages; i++) {
            doc.switchToPage(i);
            const now = new Date();
            const printedText = `Printed On: ${now.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', month: 'long', day: 'numeric', year: 'numeric' })}, ${now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).toLowerCase()}`;
            const pageText = `Page ${i + 1}/${totalPages}`;

            doc.font('Times-Roman').fontSize(7.5)
                .text(printedText, 40, 810, { lineBreak: false });
            doc.text(pageText, 500, 810, { lineBreak: false });
        }

        doc.end();
    } catch (err) {
        console.error('Sales Letter PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Sales Letter PDF' });
    }
};

const createStickerPdf = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT * FROM tbl_invoice_labour WHERE inv_id = ?`, [req.params.id]
        );

        if (!records.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        const data = records[0];

        const doc = new PDFDocument({ margin: 20, size: 'A4' });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="Stickers_${data.inv_no}.pdf"`);
        doc.pipe(res);

        const stickerWidth = 180;
        const stickerHeight = 100;
        const gapX = 10;
        const gapY = 20;

        for (let i = 0; i < 6; i++) {
            let row = Math.floor(i / 3);
            let col = i % 3;
            let x = 30 + col * (stickerWidth + gapX);
            let y = 30 + row * (stickerHeight + gapY);

            let stickerY = y;
            doc.font('Times-Bold').fontSize(8.5).text(data.inv_cus || '', x, stickerY, { width: stickerWidth });
            stickerY += 12;

            doc.font('Times-Roman').fontSize(7.5).text(data.inv_cus_addres.replace(/\r?\n|\r/g, ' ') || '', x, stickerY, { width: stickerWidth });
            const addrH = doc.heightOfString(data.inv_cus_addres || '', { width: stickerWidth, size: 7.5 });
            stickerY += Math.max(15, addrH + 2);

            doc.text(`Chassis No:- ${data.inv_chassis || ''}`, x, stickerY, { width: stickerWidth });
            stickerY += 12;
            doc.text(`Engine No:- ${data.in_engine || ''}`, x, stickerY, { width: stickerWidth });
            stickerY += 12;
            doc.text(`Inv& Date:- ${data.inv_no} & ${data.inv_inv_date ? new Date(data.inv_inv_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : ''}`, x, stickerY, { width: stickerWidth });
        }

        doc.end();
    } catch (err) {
        console.error('Sticker PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Sticker PDF' });
    }
};

const createRtoBillPdf = async (req, res) => {
    // RTO Bill is just createSalesPdf but with "SARATHY MOTORS" instead of "SARATHY BIKES PVT LTD"
    // To keep it clean, I'll essentially reuse createSalesPdf logic but change the title string.
    try {
        const [records] = await db.execute(
            `SELECT inv.*, b.branch_name, b.branch_address, b.branch_ph, b.branch_gstin, b.logo_id 
             FROM tbl_invoice_labour inv
             LEFT JOIN tbl_branch b ON b.b_id = inv.inv_branch
             WHERE inv.inv_id = ?`, [req.params.id]
        );

        if (!records.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        const data = records[0];

        const [brandRows] = await db.execute('SELECT brand_name, brand_title, brand_address, brand_state_code, show_branch_address_in_rto_bill FROM tbl_brand_config WHERE brand_status = 1 LIMIT 1');
        const activeBrand = (brandRows && brandRows.length > 0) ? String(brandRows[0].brand_name).toLowerCase().trim() : 'ktm';
        const brandTitle = (brandRows && brandRows.length > 0 && brandRows[0].brand_title) ? brandRows[0].brand_title : 'SARATHY MOTORS';
        const brandAddress = (brandRows && brandRows.length > 0 && brandRows[0].brand_address) ? brandRows[0].brand_address : 'Sarathy Bajaj Pallimukku Kollam Kerala State';
        const brandStateCode = (brandRows && brandRows.length > 0 && brandRows[0].brand_state_code) ? brandRows[0].brand_state_code : 'Code: 32 Kerala [State Code :32]';
        const showBranchAddressInRtoBill = (brandRows && brandRows.length > 0 && brandRows[0].show_branch_address_in_rto_bill === 1);

        let rtoLogoFileName = 'KtmLogo.png';
        if (activeBrand === 'bajaj') {
            rtoLogoFileName = 'BajajLogo.png';
        }
        let dynamicLogoPath = path.join(__dirname, '../public', rtoLogoFileName);

        if (data.logo_id) {
            const [logoRows] = await db.execute('SELECT logo_url FROM logo_master WHERE logo_id = ? AND is_active = 1', [data.logo_id]);
            if (logoRows && logoRows.length > 0) {
                const fetchedLogoPath = path.join(__dirname, '../public', logoRows[0].logo_url);
                if (fs.existsSync(fetchedLogoPath)) {
                    dynamicLogoPath = fetchedLogoPath;
                }
            }
        }

        const items = [{
            model: data.inv_vehicle_code || '',
            desc: data.inv_vehicle || '',
            hsn: data.inv_hsncode || '',
            rate: parseFloat(data.inv_basic_amt || 0),
            disc: parseFloat(data.inv_discount_amt || 0),
            taxable: parseFloat(data.inv_taxable_amt || 0),
            sgst: parseFloat(data.inv_sgst || 0),
            cgst: parseFloat(data.inv_cgst || 0),
            cess: parseFloat(data.inv_cess || 0),
            amount: parseFloat(data.inv_total || 0)
        }];

        const doc = new PDFDocument({ margin: 30, size: 'A4', bufferPages: true });
        let filename = `Sales_${data.inv_no}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        doc.pipe(res);

        const col = {
            sl: 40, model: 75, desc: 130, rate: 210, qty: 260, disc: 290, taxable: 340, sgst: 390, cgst: 460, cess: 510, amt: 535, end: 575
        };

        const drawHeaders = (isFirstPage) => {
            if (isFirstPage) {
                // --- Header Section ---
                let currentY = 105;
                if (showBranchAddressInRtoBill) {
                    doc.font('Times-Bold').fontSize(7.5).text('Branch Address:', 40, 30);
                    doc.font('Times-Bold').fontSize(8.5).text(data.branch_name || '', 40, 42);

                    const branchAddr = data.branch_address ? data.branch_address.replace(/\r/g, '') : '';
                    const branchAddrH = doc.heightOfString(branchAddr, { width: 220, size: 7 });
                    doc.font('Times-Roman').fontSize(7).text(branchAddr, 40, 54, { width: 220, lineGap: -1 });

                    let phY = 54 + branchAddrH + 2;
                    doc.text(`PH : ${data.branch_ph || ''}`, 40, phY);

                    if (phY + 15 > currentY) {
                        currentY = phY + 15;
                    }
                }

                doc.font('Times-Bold').fontSize(10).text(brandTitle, 30, 30, { width: 535, align: 'center' });
                doc.font('Times-Roman').fontSize(7.5).text(`${brandAddress}\n${brandStateCode}`, 30, 42, { width: 535, align: 'center' });

                // Render dynamic logo according to active brand
                if (fs.existsSync(dynamicLogoPath)) {
                    doc.image(dynamicLogoPath, 460, 20, { width: 100 });
                } else {
                    doc.fontSize(25).font('Times-Bold').text(activeBrand.toUpperCase(), 450, 30, { width: 125, align: 'right' });
                }

                doc.font('Times-Bold').fontSize(7.5).text(`GSTIN:`, 40, currentY);
                doc.font('Times-Bold').fontSize(9).text(data.branch_gstin || '32ABECS8915L1Z0', 40, currentY + 11);

                doc.fontSize(16).font('Times-Bold').text('TAX INVOICE', 30, currentY, { width: 535, align: 'center' });

                doc.moveTo(40, currentY + 25).lineTo(575, currentY + 25).lineWidth(1).stroke();

                // --- Details Section ---
                let detailY = currentY + 35;
                const fieldX1 = 40, fieldX2 = 120, fieldX3 = 390, fieldX4 = 475;
                doc.font('Times-Bold').fontSize(7.5);

                const drawFieldRow = (label1, val1, label2, val2, y, bold1 = false, bold2 = false) => {
                    doc.font('Times-Bold').text(label1, fieldX1, y);
                    doc.text(':', fieldX2 - 10, y);
                    doc.font(bold1 ? 'Times-Bold' : 'Times-Roman').text(val1 || '', fieldX2, y, { width: 250 });

                    doc.font('Times-Bold').text(label2, fieldX3, y);
                    doc.text(':', fieldX4 - 10, y);
                    doc.font(bold2 ? 'Times-Bold' : 'Times-Roman').text(val2 || '', fieldX4, y, { width: 100 });
                };

                drawFieldRow('Invoice No.', data.inv_no, 'CDMS No', data.inv_cdms_no || '', detailY, true, false);
                detailY += 12;
                drawFieldRow('Invoice Date', data.inv_inv_date ? new Date(data.inv_inv_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', 'Receipt No.', data.inv_receipt_no || '', detailY);
                detailY += 12;

                doc.font('Times-Bold').text('Billed TO', fieldX1, detailY);
                doc.text(':', fieldX2 - 10, detailY);
                doc.font('Times-Bold').text(data.inv_cus || '', fieldX2, detailY);

                doc.font('Times-Bold').text('Registration', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                doc.font('Times-Roman').text(data.inv_regn || 'KOLLAM', fieldX4, detailY);

                detailY += 12;
                doc.font('Times-Roman').text(`Mobile : ${data.inv_pho || ''}`, fieldX2, detailY);
                doc.font('Times-Bold').text('Sale Date', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                doc.font('Times-Roman').text(data.inv_inv_date ? new Date(data.inv_inv_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', fieldX4, detailY);

                detailY += 12;
                const cleanAddr = (data.inv_cus_addres || '').replace(/\r/g, '');
                const billedAddr = `${cleanAddr}\nPincode : ${data.inv_pincode || ''}\nKerala[State Code :32] INDIA`;
                const billedAddrH = doc.heightOfString(billedAddr, { width: 250, size: 7.5 });
                doc.font('Times-Roman').text(billedAddr, fieldX2, detailY, { width: 250 });

                // Right side fields continue while address is drawing
                doc.font('Times-Bold').text('Hypothecation', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                const hypValue = data.inv_hypothication || 'BAJAJ FINANCE LTD';
                doc.font('Times-Bold').text(hypValue, fieldX4, detailY, { width: 100 });

                const hypH = doc.heightOfString(hypValue, { width: 100, size: 7.5 });
                let rightY = detailY + Math.max(12, hypH);
                if (data.inv_place) {
                    doc.font('Times-Roman').text(data.inv_place, fieldX4, rightY, { width: 100 });
                    const placeH = doc.heightOfString(data.inv_place, { width: 100, size: 7.5 });
                    rightY += Math.max(12, placeH);
                }

                doc.font('Times-Bold').text('Fin Dues', fieldX3, rightY);
                doc.text(':', fieldX4 - 10, rightY);
                doc.font('Times-Roman').text(data.inv_finance_dues || '', fieldX4, rightY);
                rightY += 12;

                doc.font('Times-Bold').text('Chassis No.', fieldX3, rightY);
                doc.text(':', fieldX4 - 10, rightY);
                doc.font('Times-Bold').text(data.inv_chassis || '', fieldX4, rightY);
                rightY += 12;

                detailY = Math.max(detailY + billedAddrH + 4, rightY);

                drawFieldRow('Father/Husband', data.inv_cus_father_hus || '', 'Engine No.', data.in_engine || '', detailY, false, true);
                detailY += 12;
                drawFieldRow('Mobile No.', data.inv_pho || '', 'Color', data.inv_color || '', detailY);
                detailY += 12;
                drawFieldRow('Executive Name', data.inv_advisername || '', '', '', detailY, true);
                detailY += 12;
                drawFieldRow('Invoice Type', data.inv_type || '01', '', '', detailY);
                detailY += 12;
                drawFieldRow('Customer GSTIN', data.inv_gstin || '', '', '', detailY);

                detailY += 18;
                doc.moveTo(40, detailY).lineTo(575, detailY).lineWidth(1).stroke();
                return detailY + 10;
            } else {
                return 40;
            }
        };

        const drawTableLines = (y, height) => {
            doc.rect(col.sl, y, col.end - col.sl, height).lineWidth(0.5).stroke();
            doc.moveTo(col.model, y).lineTo(col.model, y + height).stroke();
            doc.moveTo(col.desc, y).lineTo(col.desc, y + height).stroke();
            doc.moveTo(col.rate, y).lineTo(col.rate, y + height).stroke();
            doc.moveTo(col.qty, y).lineTo(col.qty, y + height).stroke();
            doc.moveTo(col.disc, y).lineTo(col.disc, y + height).stroke();
            doc.moveTo(col.taxable, y).lineTo(col.taxable, y + height).stroke();
            doc.moveTo(col.sgst, y).lineTo(col.sgst, y + height).stroke();
            doc.moveTo(col.cgst, y).lineTo(col.cgst, y + height).stroke();
            doc.moveTo(col.cess, y).lineTo(col.cess, y + height).stroke();
            doc.moveTo(col.amt, y).lineTo(col.amt, y + height).stroke();
        };

        const drawTableHeader = (y) => {
            doc.font('Times-Bold').fontSize(7);
            const h = 30;
            doc.rect(col.sl, y, col.end - col.sl, h).lineWidth(1).stroke();

            doc.text('SL.No.', col.sl + 2, y + 10);
            doc.text('Model', col.model + 2, y + 10);
            doc.text('DESCRIPTION', col.desc + 2, y + 10);
            doc.text('RATE', col.rate + 2, y + 10);
            doc.text('QTY', col.qty + 2, y + 10);
            doc.text('DISC', col.disc + 2, y + 10);
            doc.text('TAXABLE\nAMOUNT', col.taxable + 2, y + 5);
            doc.text('SGST/\nUTGST', col.sgst + 2, y + 5);
            doc.text('CGST', col.cgst + 2, y + 10);
            doc.text('CESS', col.cess + 2, y + 10);
            doc.text('AMOUNT', col.amt + 2, y + 10);

            doc.moveTo(col.model, y).lineTo(col.model, y + h).stroke();
            doc.moveTo(col.desc, y).lineTo(col.desc, y + h).stroke();
            doc.moveTo(col.rate, y).lineTo(col.rate, y + h).stroke();
            doc.moveTo(col.qty, y).lineTo(col.qty, y + h).stroke();
            doc.moveTo(col.disc, y).lineTo(col.disc, y + h).stroke();
            doc.moveTo(col.taxable, y).lineTo(col.taxable, y + h).stroke();
            doc.moveTo(col.sgst, y).lineTo(col.sgst, y + h).stroke();
            doc.moveTo(col.cgst, y).lineTo(col.cgst, y + h).stroke();
            doc.moveTo(col.cess, y).lineTo(col.cess, y + h).stroke();
            doc.moveTo(col.amt, y).lineTo(col.amt, y + h).stroke();
            return y + h;
        };

        let currentY = drawHeaders(true);
        currentY = drawTableHeader(currentY);

        doc.font('Times-Roman').fontSize(7.5);
        items.forEach((item, idx) => {
            const desc = item.hsn ? `${item.desc || ''} / ${item.hsn}` : (item.desc || '');
            const descH = doc.heightOfString(desc, { width: col.rate - col.desc - 4, size: 7.5 });
            let rowH = Math.max(25, descH + 10);

            if (currentY + rowH > 750) {
                doc.addPage();
                currentY = drawTableHeader(40);
                doc.font('Times-Roman').fontSize(7.5);
            }
            drawTableLines(currentY, rowH);
            doc.text(idx + 1, col.sl + 5, currentY + 7);
            doc.text(item.model || '', col.model + 2, currentY + 7);
            doc.text(desc, col.desc + 2, currentY + 7, { width: col.rate - col.desc - 4 });
            doc.text(item.rate.toFixed(0), col.rate, currentY + 7, { width: col.qty - col.rate - 2, align: 'right' });
            doc.text('1', col.qty, currentY + 7, { width: col.disc - col.qty - 2, align: 'right' });
            doc.text(item.disc.toFixed(2), col.disc, currentY + 7, { width: col.taxable - col.disc - 2, align: 'right' });
            doc.text(item.taxable.toFixed(0), col.taxable, currentY + 7, { width: col.sgst - col.taxable - 2, align: 'right' });
            doc.text(item.sgst.toFixed(2), col.sgst, currentY + 7, { width: col.cgst - col.sgst - 2, align: 'right' });
            doc.text(item.cgst.toFixed(2), col.cgst, currentY + 7, { width: col.cess - col.cgst - 2, align: 'right' });
            doc.text(item.cess.toFixed(0), col.cess, currentY + 7, { width: col.amt - col.cess - 2, align: 'right' });
            doc.text(item.amount.toFixed(2), col.amt, currentY + 7, { width: col.end - col.amt - 2, align: 'right' });
            currentY += rowH;
        });

        // --- Totals Section ---
        if (currentY + 120 > 750) {
            doc.addPage();
            currentY = 40;
        }

        doc.font('Times-Bold').fontSize(7.5);
        doc.rect(col.sl, currentY, col.end - col.sl, 12).lineWidth(1).stroke();
        doc.text('TOTAL', col.qty, currentY + 3);

        let totalDisc = items.reduce((a, b) => a + b.disc, 0);
        let totalTaxable = items.reduce((a, b) => a + b.taxable, 0);
        let totalSGST = items.reduce((a, b) => a + b.sgst, 0);
        let totalCGST = items.reduce((a, b) => a + b.cgst, 0);
        let totalCess = items.reduce((a, b) => a + b.cess, 0);
        let totalAmount = items.reduce((a, b) => a + b.amount, 0);

        doc.text(totalDisc.toFixed(2), col.disc, currentY + 3, { width: col.taxable - col.disc - 2, align: 'right' });
        doc.text(totalTaxable.toFixed(0), col.taxable, currentY + 3, { width: col.sgst - col.taxable - 2, align: 'right' });
        doc.text(totalSGST.toFixed(2), col.sgst, currentY + 3, { width: col.cgst - col.sgst - 2, align: 'right' });
        doc.text(totalCGST.toFixed(2), col.cgst, currentY + 3, { width: col.cess - col.cgst - 2, align: 'right' });
        doc.text(totalCess.toFixed(0), col.cess, currentY + 3, { width: col.amt - col.cess - 2, align: 'right' });
        doc.text(totalAmount.toFixed(2), col.amt, currentY + 3, { width: col.end - col.amt - 2, align: 'right' });

        doc.moveTo(col.disc, currentY).lineTo(col.disc, currentY + 12).stroke();
        doc.moveTo(col.taxable, currentY).lineTo(col.taxable, currentY + 12).stroke();
        doc.moveTo(col.sgst, currentY).lineTo(col.sgst, currentY + 12).stroke();
        doc.moveTo(col.cgst, currentY).lineTo(col.cgst, currentY + 12).stroke();
        doc.moveTo(col.cess, currentY).lineTo(col.cess, currentY + 12).stroke();
        doc.moveTo(col.amt, currentY).lineTo(col.amt, currentY + 12).stroke();

        currentY += 12;
        const subtotal = totalAmount;
        const roundedGrandTotal = Math.round(subtotal);
        const roundOff = (roundedGrandTotal - subtotal).toFixed(2);

        const drawSummaryRow = (label, value, y) => {
            doc.rect(col.taxable, y, col.amt - col.taxable, 12).lineWidth(0.5).stroke();
            doc.rect(col.amt, y, col.end - col.amt, 12).lineWidth(0.5).stroke();
            doc.font('Times-Bold').text(label, col.taxable + 2, y + 3);
            doc.font('Times-Roman').text(parseFloat(value || 0).toFixed(2), col.amt, y + 3, { width: col.end - col.amt - 2, align: 'right' });
        };

        drawSummaryRow('Round Off', roundOff, currentY);
        currentY += 12;
        doc.rect(col.taxable, currentY, col.amt - col.taxable, 12).lineWidth(1).stroke();
        doc.rect(col.amt, currentY, col.end - col.amt, 12).lineWidth(1).stroke();
        doc.font('Times-Bold').text('Total Amount', col.taxable + 2, currentY + 3);
        doc.text(parseFloat(roundedGrandTotal).toFixed(2), col.amt, currentY + 3, { width: col.end - col.amt - 2, align: 'right' });

        currentY += 15;
        // Amount in words
        const leftWidth = 130;
        const rightWidth = col.end - col.sl - leftWidth;
        doc.rect(col.sl, currentY, leftWidth, 25).lineWidth(1).stroke();
        doc.rect(col.sl + leftWidth, currentY, rightWidth, 25).lineWidth(1).stroke();
        doc.font('Times-Bold').fontSize(9).text('AMOUNT IN WORDS', col.sl + 5, currentY + 8);
        doc.font('Times-Bold').fontSize(9.5).text(`RS: ${numberToWords(roundedGrandTotal)}`, col.sl + leftWidth + 5, currentY + 8, { width: rightWidth - 10 });

        currentY += 30;
        doc.font('Times-Bold').fontSize(8.5).text('Tax amount payable on reverse charges (in Rs.) : Nil', col.sl, currentY);

        currentY += 60;
        let rtoSignatoryName = brandTitle;

        doc.font('Times-Roman').text('Sign of Customer Or His Agent', col.sl, currentY);
        doc.font('Times-Bold').text(rtoSignatoryName, col.end - 150, currentY, {
    width: 150,
    align: 'center'
});
        doc.font('Times-Bold').fontSize(8.5).text('Authorised Signatory', col.end - 150, currentY + 12, { width: 150, align: 'center' });

        doc.moveTo(col.sl, currentY + 35).lineTo(col.end, currentY + 35).dash(2, { space: 2 }).stroke().undash();

        // Footer & Page numbers
        const totalPages = doc.bufferedPageRange().count;
        for (let i = 0; i < totalPages; i++) {
            doc.switchToPage(i);
            const now = new Date();
            const printedText = `Printed On: ${now.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', month: 'long', day: 'numeric', year: 'numeric' })}, ${now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).toLowerCase()}`;
            const pageText = `Page ${i + 1}/${totalPages}`;

            // Draw at Y=810 (safe within margin) with lineBreak: false to stay on page
            doc.font('Times-Roman').fontSize(7.5)
                .text(printedText, col.sl, 810, { lineBreak: false });
            doc.text(pageText, col.end - 50, 810, { lineBreak: false });
        }

        doc.end();

    } catch (err) {
        console.error('Sales PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Sales PDF' });
    }
}

// saveInvoice
const saveInvoice = async (req, res) => {
    console.log(req.body);

    let {
        invoiceNo, branchId, invoiceDate, customerName, chassisNo, engineNo,
        regNo, adviserId, totalAmount, mobileNo, guardian, address,
        issueType, age, cdmsNo, area, hypothication, place, receiptNo,
        financeDues, vehicle, pCode, color, gstin, basicAmount,
        discountAmount, hsnCode, taxableAmount, sgst, cgst, cess, pincode, proformaId
    } = req.body;

    // Enforce branch scoping for non-admins
    if (req.user && req.user.role == 2) {
        branchId = req.user.branch_id;
    }

    if (!invoiceNo) {
        return res.status(400).json({
            success: false,
            message: "Invoice number required"
        });
    }

    const conn = await db.getConnection();

    try {

        await conn.beginTransaction();

        // 🔹 Fetch vehicle details using chassis number, scoped to the current branch
        const [purchaseRows] = await conn.execute(
            `SELECT pi.purchaseItemId, pi.materialsId, pi.color_id, pi.product_id, pi.purchaseItemBillId
             FROM purchaseitem pi
             LEFT JOIN purchaseitembill pb ON pi.purchaseItemBillId = pb.purchaseItemBillId
             WHERE pi.chassis_no = ?
               AND pi.item_status = 'Available'
               AND pb.purch_branchId = ?
             LIMIT 1`,
            [chassisNo, branchId]
        );

        if (purchaseRows.length === 0) {
            throw new Error("Vehicle not found for this chassis number in this branch");
        }

        const vehicleCode = purchaseRows[0].materialsId;
        const colorCode = purchaseRows[0].color_id;
        const productId = purchaseRows[0].product_id;
        const purchaseItemId = purchaseRows[0].purchaseItemId;
        const purchaseItemBillId = purchaseRows[0].purchaseItemBillId;

        const insertSql = `
            INSERT INTO tbl_invoice_labour (
                inv_no,
                inv_branch,
                inv_inv_date,
                inv_cus,
                inv_chassis,
                in_engine,
                inv_regn,
                inv_advisername,
                inv_total,
                inv_pho,
                inv_cus_father_hus,
                inv_cus_addres,
                inv_type,
                inv_age,
                inv_cdms_no,
                inv_area,
                inv_hypothication,
                inv_place,
                inv_receipt_no,
                inv_finance_dues,
                inv_vehicle,
                inv_vehicle_code,
                inv_color,
                inv_gstin,
                inv_basic_amt,
                inv_discount_amt,
                inv_hsncode,
                inv_taxable_amt,
                inv_sgst,
                inv_cgst,
                inv_cess,
                inv_pincode,
                status,
                inv_color_code,
                inv_product_id,
                purchaseItemId
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
        `;

        const parsedDate = invoiceDate ? new Date(invoiceDate) : new Date();

        let finalAdviserName = adviserId || '';
        if (adviserId) {
            const [empRows] = await conn.execute(`SELECT e_first_name FROM tbl_employee WHERE emp_id = ?`, [adviserId]);
            if (empRows.length > 0) {
                finalAdviserName = empRows[0].e_first_name;
            }
        }

        const params = [
            invoiceNo,
            branchId,
            parsedDate,
            customerName || '',
            chassisNo || '',
            engineNo || '',
            regNo || '',
            finalAdviserName,
            totalAmount || 0,
            mobileNo || '',
            guardian || '',
            address || '',
            issueType || '',
            age || '',
            cdmsNo || '',
            area || '',
            hypothication || '',
            place || '',
            receiptNo || '',
            financeDues || '',
            vehicle || '',
            vehicleCode,      // inv_vehicle_code ← materialsId
            color || '',
            gstin || '',
            basicAmount || 0,
            discountAmount || 0,
            hsnCode || '',
            taxableAmount || 0,
            sgst || 0,
            cgst || 0,
            cess || 0,
            pincode || '',
            colorCode,        // inv_color_code ← color_id
            productId,        // inv_product_id ← product_id
            purchaseItemId
        ];

        const [result] = await conn.execute(insertSql, params);

        if (proformaId) {
            await conn.execute(
                `UPDATE tbl_proforma SET pro_status = 2 WHERE pro_id = ?`,
                [proformaId]
            );
        }

        if (chassisNo && purchaseItemBillId) {
            // 🔹 Only mark THIS specific purchaseitem record as Delivered.
            // Using purchaseItemBillId + chassis_no ensures we do NOT affect
            // other entries with the same chassis_no on different branches
            // or past entries of the same chassis_no on this branch.
            await conn.execute(
                `UPDATE purchaseitem 
                 SET item_status = 'Delivered' 
                 WHERE chassis_no = ? AND purchaseItemBillId = ?`,
                [chassisNo, purchaseItemBillId]
            );

            // 🔹 Decrement stock in tbl_stock
            await updateStockQuantity(conn, productId, branchId, -1);
        }

        await conn.commit();

        res.json({
            success: true,
            message: "Sales invoice saved successfully",
            inv_id: result.insertId
        });

    } catch (err) {

        await conn.rollback();
        console.error("Failed to save sales invoice:", err);

        res.status(500).json({
            success: false,
            message: "Failed to save sales invoice"
        });

    } finally {
        conn.release();
    }
};

// saveInvoice SP
// const saveInvoice = async (req, res) => {
//     console.log(req.body);

//     let {
//         invoiceNo, branchId, invoiceDate, customerName, chassisNo, engineNo,
//         regNo, adviserId, totalAmount, mobileNo, guardian, address,
//         issueType, age, cdmsNo, area, hypothication, place, receiptNo,
//         financeDues, vehicle, pCode, color, gstin, basicAmount,
//         discountAmount, hsnCode, taxableAmount, sgst, cgst, cess, pincode, proformaId
//     } = req.body;

//     // Enforce branch scoping for non-admins
//     if (req.user && req.user.role == 2) {
//         branchId = req.user.branch_id;
//     }

//     if (!invoiceNo) {
//         return res.status(400).json({
//             success: false,
//             message: "Invoice number required"
//         });
//     }

//     const conn = await db.getConnection();

//     try {
//         const parsedDate = invoiceDate ? new Date(invoiceDate) : new Date();

//         const params = [
//             invoiceNo, branchId, parsedDate, customerName || '', chassisNo || '', engineNo || '',
//             regNo || '', adviserId || null, totalAmount || 0, mobileNo || '', guardian || '',
//             address || '', issueType || '', age || '', cdmsNo || '', area || '',
//             hypothication || '', place || '', receiptNo || '', financeDues || '',
//             vehicle || '', color || '', gstin || '', basicAmount || 0, discountAmount || 0,
//             hsnCode || '', taxableAmount || 0, sgst || 0, cgst || 0, cess || 0, pincode || '',
//             proformaId || null
//         ];

//         const [rows] = await conn.execute(`CALL saveSalesInvoice(
//             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 
//             ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
//         )`, params);

//         const spResult = rows[0][0];

//         if (spResult.invId === 0) {
//             return res.status(400).json({
//                 success: false,
//                 message: spResult.message 
//             });
//         }

//         res.json({
//             success: true,
//             message: spResult.message,
//             inv_id: spResult.invId
//         });

//     } catch (err) {
//         console.error("Failed to save sales invoice:", err);
//         res.status(500).json({
//             success: false,
//             message: "Failed to save sales invoice"
//         });
//     } finally {
//         conn.release();
//     }
// };

const updateInvoice = async (req, res) => {
    const { id } = req.params;
    let {
        invoiceNo, branchId, invoiceDate, customerName, chassisNo, engineNo,
        regNo, adviserId, totalAmount, mobileNo, guardian, address,
        issueType, age, cdmsNo, area, hypothication, place, receiptNo,
        financeDues, vehicle, pCode, color, gstin, basicAmount,
        discountAmount, hsnCode, taxableAmount, sgst, cgst, cess, pincode,
        invColorCode, invProductId
    } = req.body;

    // Enforce branch scoping for non-admins (role 2)
    if (req.user && req.user.role == 2) {
        branchId = req.user.branch_id;
    }

    if (!id || !invoiceNo) return res.status(400).json({ success: false, message: 'Invoice ID and number required' });
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();

        // Check if invoice number already exists for another invoice
        const [existingInvoice] = await conn.execute(
            'SELECT inv_id FROM tbl_invoice_labour WHERE inv_no = ? AND inv_id != ? LIMIT 1',
            [invoiceNo, id]
        );

        if (existingInvoice.length > 0) {
            await conn.rollback();
            return res.json({ success: false, message: 'Invoice number already exists.' });
        }

        const updateSql = `
            UPDATE tbl_invoice_labour SET
                inv_no=?, inv_branch=?, inv_inv_date=?, inv_cus=?, inv_chassis=?, in_engine=?, 
                inv_regn=?, inv_advisername=?, inv_total=?, inv_pho=?, inv_cus_father_hus=?, 
                inv_cus_addres=?, inv_type=?, inv_age=?, inv_cdms_no=?, inv_area=?, inv_hypothication=?, inv_place=?, 
                inv_receipt_no=?, inv_finance_dues=?, inv_vehicle=?, inv_vehicle_code=?, inv_color=?, inv_gstin=?, 
                inv_basic_amt=?, inv_discount_amt=?, inv_hsncode=?, inv_taxable_amt=?, inv_sgst=?, inv_cgst=?, inv_cess=?, 
                inv_pincode=?, inv_color_code=?, inv_product_id=?
            WHERE inv_id=?
        `;

        const parsedDate = invoiceDate ? new Date(invoiceDate) : new Date();

        const safeProductId = invProductId !== undefined && invProductId !== null && invProductId !== '' ? parseInt(invProductId, 10) || 0 : 0;
        const safeColorCode = invColorCode !== undefined && invColorCode !== null && invColorCode !== '' ? parseInt(invColorCode, 10) || 0 : 0;

        let finalAdviserName = adviserId || '';
        if (adviserId) {
            const [empRows] = await conn.execute(`SELECT e_first_name FROM tbl_employee WHERE emp_id = ?`, [adviserId]);
            if (empRows.length > 0) {
                finalAdviserName = empRows[0].e_first_name;
            }
        }

        const params = [
            invoiceNo, branchId, parsedDate, customerName, chassisNo || '', engineNo || '',
            regNo || '', finalAdviserName, totalAmount, mobileNo || '', guardian || '',
            address || '', issueType || '', age || '', cdmsNo || '', area || '', hypothication || '', place || '',
            receiptNo || '', financeDues || '', vehicle || '', pCode || '', color || '', gstin || '',
            basicAmount || 0, discountAmount || 0, hsnCode || '', taxableAmount || 0, sgst || 0, cgst || 0, cess || 0,
            pincode || '', safeColorCode, safeProductId, id
        ];

        await conn.execute(updateSql, params);

        await conn.commit();
        res.json({ success: true, message: 'Sales invoice updated successfully', inv_id: id });
    } catch (err) {
        await conn.rollback();
        console.error('Failed to update sales invoice:', err);
        res.status(500).json({ success: false, message: 'Failed to update sales invoice' });
    } finally {
        conn.release();
    }
};

const getSalesExecutives = async (req, res) => {
    const branchName = req.query.branchName;
    try {
        let rows = [];
        if (branchName) {
            [rows] = await db.execute(
                `SELECT emp_id, e_first_name FROM tbl_employee
                 WHERE e_branch = ? AND e_designation = 'Executive' ORDER BY e_first_name`, [branchName]
            );
        } else {
            [rows] = await db.execute(
                `SELECT emp_id, e_first_name FROM tbl_employee WHERE e_designation = 'Executive' ORDER BY e_first_name`
            );
        }
        res.json({ success: true, data: rows });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Failed to fetch executives' });
    }
};

const createSalesPdfByNo = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT inv.*, b.branch_name, b.branch_address, b.branch_ph, b.branch_gstin 
             FROM tbl_invoice_labour inv
             LEFT JOIN tbl_branch b ON b.b_id = inv.inv_branch
             WHERE inv.inv_no = ?`, [req.params.no]
        );
        if (!records.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        req.params.id = records[0].inv_id;
        return createSalesPdf(req, res);
    } catch (err) {
        console.error('Sales PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Sales PDF' });
    }
};

const createSalesLetterPdfByNo = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT inv_id FROM tbl_invoice_labour WHERE inv_no = ?`, [req.params.no]
        );
        if (!records.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        req.params.id = records[0].inv_id;
        return createSalesLetterPdf(req, res);
    } catch (err) {
        console.error('Sales Letter PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Sales Letter PDF' });
    }
};

const createStickerPdfByNo = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT inv_id FROM tbl_invoice_labour WHERE inv_no = ?`, [req.params.no]
        );
        if (!records.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        req.params.id = records[0].inv_id;
        return createStickerPdf(req, res);
    } catch (err) {
        console.error('Sticker PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Sticker PDF' });
    }
};

const createRtoBillPdfByNo = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT inv_id FROM tbl_invoice_labour WHERE inv_no = ?`, [req.params.no]
        );
        if (!records.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        req.params.id = records[0].inv_id;
        return createRtoBillPdf(req, res);
    } catch (err) {
        console.error('RTO Bill PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate RTO Bill PDF' });
    }
};

const getInvoice = async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT inv.*, b.branch_name FROM tbl_invoice_labour inv
             LEFT JOIN tbl_branch b ON b.b_id = inv.inv_branch 
             WHERE inv.inv_id = ?`, [req.params.id]
        );
        if (!rows.length) return res.status(404).json({ success: false, message: 'Invoice not found' });
        res.json({ success: true, data: rows[0] });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Failed to fetch invoice details' });
    }
};

module.exports = {
    getNextInvoiceNo,
    getAllLabourCodes,
    getLabourDetails,
    getHypothecationOptions,
    getChassisRecords,
    listInvoices,
    getInvoice,
    createSalesPdf,
    createSalesLetterPdf,
    createStickerPdf,
    createRtoBillPdf,
    createSalesPdfByNo,
    createSalesLetterPdfByNo,
    createStickerPdfByNo,
    createRtoBillPdfByNo,
    getSalesExecutives,
    saveInvoice,
    updateInvoice,
    getLabourByCode
};
