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

const getNextBranchTransferNo = async (req, res) => {
    let branchId = (req.query.branchId || '').toString().trim();
    if (req.user && req.user.role == 2) {
        branchId = String(req.user.branch_id || '').trim();
    }
    
    try {
        if (!branchId) return res.status(400).json({ success: false, message: 'branchId is required' });
        
        const currentYear = new Date().getFullYear().toString();
        
        // 🔹 Fetch branch_id from tbl_branch
        const [branchRows] = await db.execute(
            `SELECT branch_id FROM tbl_branch WHERE b_id = ?`,
            [branchId]
        );

        let brand_id = branchId;
        if (branchRows.length > 0 && branchRows[0].branch_id) {
            brand_id = branchRows[0].branch_id;
        }

        const prefix = `CN${currentYear}${brand_id}`;

        // 🔹 Fetch last transfer note matching the new prefix
        const [rows] = await db.execute(
            `SELECT debit_note_no
             FROM tbl_branch_transfer
             WHERE ic_branch = ?
               AND debit_note_no LIKE ?
             ORDER BY lc_id DESC
             LIMIT 1`,
            [branchId, `${prefix}%`]
        );

        let nextRunningNumber = 1;
        let padLength = 5; // Default standard length

        if (rows.length > 0 && rows[0].debit_note_no) {
            const lastNo = rows[0].debit_note_no;
            console.log("Max transfer no fetched from DB:", lastNo);

            // Dynamically strip the prefix to get the pure serial number
            const serialStr = lastNo.substring(prefix.length);
            const lastNumber = parseInt(serialStr, 10);
            
            if (!isNaN(lastNumber)) {
                nextRunningNumber = lastNumber + 1;
                // Measure the length of the existing serial to maintain formatting
                padLength = serialStr.length > 0 ? serialStr.length : 5;
            }
        } else {
            console.log("No previous transfer no found for prefix:", prefix);
        }

        const formattedRunningNumber = nextRunningNumber
            .toString()
            .padStart(padLength, '0');

        const newTransferNumber = `${prefix}${formattedRunningNumber}`;
        console.log("Generated new transfer no:", newTransferNumber);

        res.json({ success: true, transferNo: newTransferNumber });
    } catch (err) {
        console.error(err);
        res.status(500).json({ success: false, message: 'Failed to generate transfer number' });
    }
};


const getAvailableStock = async (req, res) => {
    let branchId = (req.query.branchId || '').toString().trim();
    if (req.user && req.user.role == 2) {
        branchId = String(req.user.branch_id || '').trim();
    }
    try {
        if (!branchId || branchId === 'null') {
            return res.json({ success: true, data: [] });
        }

        let sql = `
            SELECT 
                pi.purchaseItemId AS stock_id,
                COALESCE(latest_bt.lnstitute_branch_id, pb.purch_branchId) AS stock_branch,
                pi.chassis_no AS stock_chassis_no,
                pi.chassis_no AS chassis_no,
                pi.engine_no AS stock_engine_no,
                pi.engine_no AS engine_no,
                pi.materialName AS stock_model,
                pi.materialName AS vehicle,
                pi.color_name AS stock_colour,
                pi.color_name AS color,
                pi.materialsId AS stock_type,
                pi.materialsId AS p_code,
                pb.invoiceDate AS stock_date,
                pb.total_bill_amount AS total_bill_amount,
                COALESCE(lc.purchase_cost, 0) AS lc_rate
            FROM purchaseitem pi
            JOIN purchaseitembill pb ON pb.purchaseItemBillId = pi.purchaseItemBillId
            LEFT JOIN tbl_labour_code lc ON lc.labour_code = pi.materialsId
            LEFT JOIN (
                SELECT bt1.*
                FROM tbl_branch_transfer bt1
                INNER JOIN (
                    SELECT chassis_no, MAX(lc_id) AS max_id
                    FROM tbl_branch_transfer
                    GROUP BY chassis_no
                ) bt2 ON bt1.lc_id = bt2.max_id
            ) latest_bt ON latest_bt.chassis_no = pi.chassis_no
            WHERE pi.item_status = 'Available'
              AND COALESCE(latest_bt.lnstitute_branch_id, pb.purch_branchId) = ?
            ORDER BY pi.purchaseItemId DESC
        `;

        const [rows] = await db.execute(sql, [branchId]);
        res.json({ success: true, data: rows });
    } catch (err) { 
        console.error('getAvailableStock Error:', err); 
        res.status(500).json({ success: false, message: 'Failed to fetch stock' }); 
    }
};

const getInstitutionCustomerName = async (req, res) => {
    const institutionId = parseInt((req.query.institutionId || '').toString(), 10) || 0;
    let branchId = (req.query.branchId || '').toString().trim();
    if (req.user && req.user.role == 2) {
        branchId = String(req.user.branch_id || '').trim();
    }
    if (!institutionId) {
        return res.status(400).json({ success: false, message: 'institutionId required' });
    }

    try {
        let sql = `SELECT lnstitute_name
                   FROM tbl_branch_transfer
                   WHERE lnstitute_branch_id = ?
                     AND TRIM(COALESCE(lnstitute_name, '')) <> ''`;
        const params = [institutionId];

        if (branchId) {
            sql += ' AND ic_branch = ?';
            params.push(branchId);
        }

        sql += ' ORDER BY lc_id DESC LIMIT 1';
        const [rows] = await db.execute(sql, params);

        return res.json({
            success: true,
            name: (rows[0]?.lnstitute_name || '').toString().trim()
        });
    } catch (err) {
        console.error(err);
        return res.status(500).json({ success: false, message: 'Failed to fetch institution customer name' });
    }
};

const listBranchTransfers = async (req, res) => {
    const branchId = req.query.branchId || null;
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.max(1, parseInt(req.query.limit) || 25);
    const search = (req.query.search || '').trim();
    const offset = (page - 1) * limit;

    try {
        let conditions = ["tbl_branch_transfer.status <> '0'"];
        let params = [];

        if (branchId) {
            conditions.push('tbl_branch_transfer.ic_branch = ?');
            params.push(branchId);
        }
        if (search) {
            conditions.push('(debit_note_no LIKE ? OR vehicle LIKE ? OR chassis_no LIKE ?)');
            params.push(`%${search}%`, `%${search}%`, `%${search}%`);
        }

        const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : '';

        const mainSql = `SELECT
                tbl_branch_transfer.*,
                tbl_branch.branch_name
             FROM tbl_branch_transfer
             LEFT JOIN tbl_branch ON tbl_branch.b_id = tbl_branch_transfer.ic_branch
             ${where}
             ORDER BY lc_id DESC
             LIMIT ${limit} OFFSET ${offset}`;

        const countSql = `SELECT COUNT(*) as total
             FROM tbl_branch_transfer
             ${where}`;

        const [rows] = params.length ? await db.execute(mainSql, params) : await db.execute(mainSql);
        const [countRows] = params.length ? await db.execute(countSql, params) : await db.execute(countSql);

        res.json({ success: true, data: rows, total: countRows[0].total, page, limit });

    } catch (err) {
        console.error('listBranchTransfers error:', err.message || err);
        res.status(500).json({ success: false, message: 'Failed to fetch transfers' });
    }
};

const getBranchTransfer = async (req, res) => {
    try {
        const [rows] = await db.execute(
            `SELECT tbl_branch_transfer.*, b1.branch_name as from_branch_name, b2.branch_name as to_branch_name
             FROM tbl_branch_transfer
             LEFT JOIN tbl_branch b1 ON b1.b_id = tbl_branch_transfer.ic_branch
             LEFT JOIN tbl_branch b2 ON b2.b_id = tbl_branch_transfer.lnstitute_branch_id
             WHERE lc_id = ? ${req.user && req.user.role == 2 ? 'AND tbl_branch_transfer.ic_branch = ?' : ''}`,
            req.user && req.user.role == 2 ? [req.params.id, req.user.branch_id] : [req.params.id]
        );
        if (!rows.length) return res.status(404).json({ success: false, message: 'Not found' });
        res.json({ success: true, transfer: rows[0], items: [] });
    } catch (err) { console.error(err); res.status(500).json({ success: false, message: 'Failed to fetch transfer' }); }
};

const saveBranchTransfer = async (req, res) => {
    const {
        transferNo,
        fromBranchId,
        toBranchId,
        transferDate,
        issueType,
        institutionName,
        institutionAddress,
        items
    } = req.body;
    if (!toBranchId) return res.status(400).json({ success: false, message: 'Required fields missing' });
    const conn = await db.getConnection();
    try {
        await conn.beginTransaction();
        let effectiveFromBranchId = (fromBranchId || req.query.branchId || '').toString().trim();

        if (req.user && req.user.role == 2) {
            effectiveFromBranchId = String(req.user.branch_id || '').trim();
        }
        if (!effectiveFromBranchId) {
            await conn.rollback();
            return res.status(400).json({ success: false, message: 'From branch is required' });
        }

        const year = new Date().getFullYear().toString();
        
        // 🔹 Fetch branch_id from tbl_branch
        const [branchRows] = await conn.execute(
            `SELECT branch_id FROM tbl_branch WHERE b_id = ?`,
            [effectiveFromBranchId]
        );

        let brand_id = effectiveFromBranchId;
        if (branchRows.length > 0 && branchRows[0].branch_id) {
            brand_id = branchRows[0].branch_id;
        }

        const prefix = `CN${year}${brand_id}`;

        // 🔹 Fetch last transfer note matching the new prefix
        const [rows] = await conn.execute(
            `SELECT debit_note_no
             FROM tbl_branch_transfer
             WHERE ic_branch = ?
               AND debit_note_no LIKE ?
             ORDER BY lc_id DESC
             LIMIT 1`,
            [effectiveFromBranchId, `${prefix}%`]
        );

        let nextRunningNumber = 1;
        let padLength = 5;

        if (rows.length > 0 && rows[0].debit_note_no) {
            const lastNo = rows[0].debit_note_no;
            const serialStr = lastNo.substring(prefix.length);
            const lastNumber = parseInt(serialStr, 10);
            
            if (!isNaN(lastNumber)) {
                nextRunningNumber = lastNumber + 1;
                padLength = serialStr.length > 0 ? serialStr.length : 5;
            }
        }

        const formattedRunningNumber = nextRunningNumber.toString().padStart(padLength, '0');
        const finalTransferNo = `${prefix}${formattedRunningNumber}`;

        const firstItem = (items && items[0]) || {};
        let amount = Number(firstItem.amount || 0) || 0;
        let vehicleColorId = (firstItem.colorId || firstItem.colorCode || '').toString().trim();
        const productId = (firstItem.productId || firstItem.pCode || '').toString().trim();

        // Force amount to be purchase_cost from tbl_labour_code by vehicle_code (pCode)
        const vehicleCode = (firstItem.pCode || '').toString().trim();
        if (vehicleCode) {
            const [costRows] = await conn.execute(
                `SELECT purchase_cost FROM tbl_labour_code WHERE labour_code = ? LIMIT 1`,
                [vehicleCode]
            );
            if (costRows.length && costRows[0].purchase_cost != null) {
                amount = Number(costRows[0].purchase_cost);
            }
        }

        // If color id is not provided by UI, resolve it from DB by chassis/color.
        if (!vehicleColorId) {
            const chassisNo = (firstItem.chassisNo || '').toString().trim();
            const colorName = (firstItem.colour || '').toString().trim();

            if (chassisNo) {
                const [piRows] = await conn.execute(
                    `SELECT color_id
                     FROM purchaseitem
                     WHERE chassis_no = ? AND TRIM(COALESCE(color_id, '')) <> ''
                     ORDER BY purchaseItemId DESC
                     LIMIT 1`,
                    [chassisNo]
                );
                vehicleColorId = (piRows?.[0]?.color_id || '').toString().trim();
            }

            if (!vehicleColorId && chassisNo) {
                const [btRows] = await conn.execute(
                    `SELECT vehicle_color_id
                     FROM tbl_branch_transfer
                     WHERE chassis_no = ? AND TRIM(COALESCE(vehicle_color_id, '')) <> ''
                     ORDER BY lc_id DESC
                     LIMIT 1`,
                    [chassisNo]
                );
                vehicleColorId = (btRows?.[0]?.vehicle_color_id || '').toString().trim();
            }

            if (!vehicleColorId && colorName) {
                const [modelRows] = await conn.execute(
                    `SELECT mod_code
                     FROM tbl_model
                     WHERE UPPER(TRIM(mod_name)) = UPPER(TRIM(?))
                       AND TRIM(COALESCE(mod_code, '')) <> ''
                     LIMIT 1`,
                    [colorName]
                );
                vehicleColorId = (modelRows?.[0]?.mod_code || '').toString().trim();
            }
        }

        const [result] = await conn.execute(
            `INSERT INTO tbl_branch_transfer (
                debit_note_no, ic_branch, lnstitute_branch_id, debit_note_date, issue_type,
                lnstitute_name, institute_addrss, chassis_no, engine_no, vehicle, vehicle_color,
                vehicle_code, vehicle_color_id, product_id, trans_total, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                finalTransferNo,
                effectiveFromBranchId,
                toBranchId,
                transferDate || new Date(),
                issueType || '',
                institutionName || '',
                institutionAddress || '',
                firstItem.chassisNo || '',
                firstItem.engineNo || '',
                firstItem.model || '',
                firstItem.color || firstItem.colour || '',
                firstItem.pCode || '',
                vehicleColorId,
                productId,
                amount,
                1
            ]
        );
        const lcId = result.insertId;

        // --- NEW: Update item status and create destination records ---
        const chassisNo = (firstItem.chassisNo || '').toString().trim();
        if (chassisNo) {
            // 1. Fetch source purchaseitem record
            const [sourceItems] = await conn.execute(
                `SELECT pi.*, pb.invoiceTime, pb.purcha_vend_addrs, pb.rc_no, pb.rac_date, pb.hsn_code, pb.purc_gstin, pb.purc_basic_total, pb.purc_tax_total, pb.purc_grand_total 
                 FROM purchaseitem pi 
                 LEFT JOIN purchaseitembill pb ON pi.purchaseItemBillId = pb.purchaseItemBillId 
                 WHERE pi.chassis_no = ? AND pi.item_status = 'Available'
                 LIMIT 1`,
                [chassisNo]
            );

            if (sourceItems.length > 0) {
                const sourceItem = sourceItems[0];

                // 2. Update source status to 'Transfered'
                await conn.execute(
                    `UPDATE purchaseitem SET item_status = 'Transfered' WHERE purchaseItemId = ?`,
                    [sourceItem.purchaseItemId]
                );

                // 🔹 Decrement stock at source branch
                await updateStockQuantity(conn, sourceItem.product_id, effectiveFromBranchId, -1);

                // 🔹 Increment stock at destination branch
                await updateStockQuantity(conn, sourceItem.product_id, toBranchId, 1);

                // 3. Get from_branch_name for vendor name
                const [branchRows] = await conn.execute(
                    `SELECT branch_name FROM tbl_branch WHERE b_id = ?`,
                    [effectiveFromBranchId]
                );
                const fromBranchName = branchRows?.[0]?.branch_name || 'Source Branch';

                // 4. Create new purchaseitembill for destination
                const [billResult] = await conn.execute(
                    `INSERT INTO purchaseitembill (
                        invoiceNo, purch_branchId, invoiceDate, pucha_vendorName, bill_status, total_bill_amount,
                        invoiceTime, purcha_vend_addrs, rc_no, rac_date, hsn_code, purc_gstin, purc_basic_total, purc_tax_total, purc_grand_total
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [
                        finalTransferNo,
                        toBranchId,
                        transferDate || new Date(),
                        fromBranchName,
                        0, // Open
                        amount || 0,
                        sourceItem.invoiceTime || '',
                        sourceItem.purcha_vend_addrs || '',
                        sourceItem.rc_no || '',
                        sourceItem.rac_date || null,
                        sourceItem.hsn_code || '',
                        sourceItem.purc_gstin || '',
                        sourceItem.purc_basic_total || 0,
                        sourceItem.purc_tax_total || 0,
                        Math.round(amount || 0)
                    ]
                );
                const newBillId = billResult.insertId;

                // 5. Create new purchaseitem for destination
                await conn.execute(
                    `INSERT INTO purchaseitem (
                        purchaseItemBillId, product_id, materialsId, materialName, chassis_no,
                        engine_no, color_name, color_id, p_date, sale_type, lc_rate, branch_transfer, item_status, model_family, item_hsn_code, overall_age
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Available', ?, ?, ?)`,
                    [
                        newBillId,
                        sourceItem.product_id,
                        sourceItem.materialsId,
                        sourceItem.materialName,
                        sourceItem.chassis_no,
                        sourceItem.engine_no,
                        sourceItem.color_name,
                        sourceItem.color_id,
                        sourceItem.p_date || transferDate || new Date(),
                        sourceItem.sale_type,
                        amount || sourceItem.lc_rate || 0,
                        toBranchId,
                        sourceItem.model_family || null,
                        sourceItem.item_hsn_code || null,
                        sourceItem.overall_age || ''
                    ]
                );
            }
        }

        await conn.commit();
        res.json({ success: true, message: 'Branch transfer saved', lc_id: lcId, transferNo: finalTransferNo });
    } catch (err) {
        await conn.rollback();
        console.error('saveBranchTransfer error:', err);
        res.status(500).json({ success: false, message: 'Failed to save transfer', error: err.message });
    }
    finally { conn.release(); }
};

const createBranchTransferPdf = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT bt.*, b.branch_name as from_branch_name, b.branch_address as from_branch_address, b.branch_ph as from_branch_ph, b.branch_gstin as from_branch_gstin, b.logo_id as from_logo_id
             FROM tbl_branch_transfer bt
             LEFT JOIN tbl_branch b ON b.b_id = bt.ic_branch
             WHERE bt.lc_id = ? ${req.user && req.user.role == 2 ? 'AND bt.ic_branch = ?' : ''}`,
            req.user && req.user.role == 2 ? [req.params.id, req.user.branch_id] : [req.params.id]
        );

        if (!records.length) return res.status(404).json({ success: false, message: 'Transfer record not found' });
        const data = records[0];

        const [brandRows] = await db.execute('SELECT brand_name, brand_title, brand_address, brand_state_code FROM tbl_brand_config WHERE brand_status = 1 LIMIT 1');
        const activeBrand = (brandRows && brandRows.length > 0) ? String(brandRows[0].brand_name).toLowerCase().trim() : 'ktm';
        const brandTitle = (brandRows && brandRows.length > 0 && brandRows[0].brand_title) ? brandRows[0].brand_title : 'SARATHY MOTORS';
        const brandAddress = (brandRows && brandRows.length > 0 && brandRows[0].brand_address) ? brandRows[0].brand_address : 'Sarathy Bajaj Pallimukku Kollam Kerala State\nCode: 32 Kerala [State Code :32]';
        const brandStateCode = (brandRows && brandRows.length > 0 && brandRows[0].brand_state_code) ? brandRows[0].brand_state_code : '';

        let logoFileName = 'KtmLogo.png';
        if (activeBrand === 'bajaj') {
            logoFileName = 'BajajLogo.png';
        }
        let dynamicLogoPath = path.join(__dirname, '../public', logoFileName);

        if (data.from_logo_id) {
            const [logoRows] = await db.execute('SELECT logo_url FROM logo_master WHERE logo_id = ? AND is_active = 1', [data.from_logo_id]);
            if (logoRows && logoRows.length > 0) {
                const fetchedLogoPath = path.join(__dirname, '../public', logoRows[0].logo_url);
                if (fs.existsSync(fetchedLogoPath)) {
                    dynamicLogoPath = fetchedLogoPath;
                }
            }
        }

        const doc = new PDFDocument({ margin: 30, size: 'A4', bufferPages: true });
        let filename = `BranchTransfer_${data.debit_note_no}.pdf`;
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
        doc.pipe(res);

        const col = { sl: 40, desc: 90, amt: 470, end: 575 };

        const drawHeaders = (isFirstPage) => {
            if (isFirstPage) {
                // Top Left: Branch Address
                doc.font('Times-Bold').fontSize(7.5).text('Branch Address:', 40, 30);
                doc.font('Times-Bold').fontSize(8.5).text(data.from_branch_name || '', 40, 42);

                const branchAddr = data.from_branch_address ? data.from_branch_address.replace(/\r/g, '') : '';
                const branchAddrH = doc.heightOfString(branchAddr, { width: 220, size: 7 });
                doc.font('Times-Roman').fontSize(7).text(branchAddr, 40, 54, { width: 220, lineGap: -1 });

                let branchY = 54 + branchAddrH + 2;
                doc.text(`PH : ${data.from_branch_ph || ''}`, 40, branchY);

                // Top Center: Sarathy Motors
                doc.font('Times-Bold').fontSize(10).text(brandTitle, 30, 30, { width: 535, align: 'center' });
                const centerAddrText = brandStateCode ? `${brandAddress}\n${brandStateCode}` : brandAddress;
                doc.font('Times-Roman').fontSize(7.5).text(centerAddrText, 30, 42, { width: 535, align: 'center' });

                // Render dynamic logo according to active brand
                if (fs.existsSync(dynamicLogoPath)) {
                    doc.image(dynamicLogoPath, 460, 20, { width: 100 });
                } else {
                    doc.fontSize(25).font('Times-Bold').text(activeBrand.toUpperCase(), 450, 30, { width: 125, align: 'right' });
                }

                // GSTIN Section
                doc.font('Times-Bold').fontSize(7.5).text(`GSTIN:`, 40, 133);
                doc.font('Times-Bold').fontSize(9).text(data.from_branch_gstin || '32ABECS8915L1Z0', 40, 148);

                doc.fontSize(16).font('Times-Bold').text('BRANCH TRANSFER', 30, 140, { width: 535, align: 'center' });
                doc.moveTo(40, 175).lineTo(575, 175).lineWidth(1).stroke();

                // Details Section
                let detailY = 185;
                const fieldX1 = 40, fieldX2 = 120, fieldX3 = 390, fieldX4 = 460;
                doc.font('Times-Bold').fontSize(7.5);

                const drawFieldRow = (label1, val1, label2, val2, y, bold1 = false, bold2 = false) => {
                    doc.font('Times-Bold').text(label1, fieldX1, y);
                    doc.text(':', fieldX2 - 10, y);
                    doc.font(bold1 ? 'Times-Bold' : 'Times-Roman').text(val1 || '', fieldX2, y, { width: 250 });

                    doc.font('Times-Bold').text(label2, fieldX3, y);
                    doc.text(':', fieldX4 - 10, y);
                    doc.font(bold2 ? 'Times-Bold' : 'Times-Roman').text(val2 || '', fieldX4, y, { width: 115 });
                };

                drawFieldRow('Invoice No.', data.debit_note_no, 'Vehicle', data.vehicle || '', detailY, false, true);
                detailY += 12;
                drawFieldRow('Invoice Date', data.debit_note_date ? new Date(data.debit_note_date).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' }) : '', 'Code.', data.vehicle_code || '', detailY);
                detailY += 12;

                doc.font('Times-Bold').text('Transfer TO', fieldX1, detailY);
                doc.text(':', fieldX2 - 10, detailY);
                let destName = data.lnstitute_name || '';
                let destNameH = doc.heightOfString(destName, { width: 250, size: 7.5 });
                doc.font('Times-Bold').text(destName, fieldX2, detailY, { width: 250 });

                doc.font('Times-Bold').text('Color', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                doc.font('Times-Roman').text(data.vehicle_color || '', fieldX4, detailY);
                detailY += Math.max(12, destNameH);

                let destAddrY = detailY;
                const destAddr = `${data.institute_addrss || ''}\n\nKerala[State Code :32] INDIA`;
                const destAddrH = doc.heightOfString(destAddr, { width: 250, size: 7.5 });
                doc.font('Times-Roman').text(destAddr, fieldX2, detailY, { width: 250 });

                doc.font('Times-Bold').text('Chassis No.', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                doc.font('Times-Bold').text(data.chassis_no || '', fieldX4, detailY);
                detailY += 12;

                doc.font('Times-Bold').text('Engine No', fieldX3, detailY);
                doc.text(':', fieldX4 - 10, detailY);
                doc.font('Times-Bold').text(data.engine_no || '', fieldX4, detailY);
                detailY += 12;

                let finalDetailY = Math.max(detailY, destAddrY + destAddrH + 10);
                drawFieldRow('Issue Type', data.issue_type || '', '', '', finalDetailY);

                doc.moveTo(40, finalDetailY + 15).lineTo(575, finalDetailY + 15).lineWidth(1).stroke();
                return finalDetailY + 30;
            }
            return 40;
        };

        const drawTableHeader = (y) => {
            doc.font('Times-Bold').fontSize(7.5);
            doc.rect(col.sl, y, col.end - col.sl, 25).stroke();
            doc.text('Sl.No', col.sl + 2, y + 8);
            doc.text('.', col.sl + 2, y + 16);
            doc.text('Description', col.desc + 2, y + 8);
            doc.text('Amount', col.amt + 2, y + 8);

            doc.moveTo(col.desc, y).lineTo(col.desc, y + 25).stroke();
            doc.moveTo(col.amt, y).lineTo(col.amt, y + 25).stroke();
            return y + 25;
        };

        let currentY = drawHeaders(true);
        currentY = drawTableHeader(currentY);

        // Row
        const descText = `ISSUES TO ${data.lnstitute_name} COST OF ONE NEW ${data.vehicle}MOTORCYCLE .(P.CODE :${data.vehicle_code})`;
        const descH = doc.heightOfString(descText, { width: col.amt - col.desc - 10, size: 7.5 });
        const rowH = Math.max(25, descH + 10);

        doc.rect(col.sl, currentY, col.end - col.sl, rowH).stroke();
        doc.moveTo(col.desc, currentY).lineTo(col.desc, currentY + rowH).stroke();
        doc.moveTo(col.amt, currentY).lineTo(col.amt, currentY + rowH).stroke();

        doc.font('Times-Roman').fontSize(7.5);
        doc.text('1', col.sl + 5, currentY + 8);
        doc.text(descText, col.desc + 5, currentY + 8, { width: col.amt - col.desc - 10, align: 'center' });
        doc.text('', col.amt + 5, currentY + 8); // Amount in row matches image (empty)

        currentY += rowH;

        // Totals
        doc.rect(col.sl, currentY, col.end - col.sl, 15).stroke();
        doc.moveTo(col.amt, currentY).lineTo(col.amt, currentY + 15).stroke();
        doc.font('Times-Bold').text('Total Amount', col.sl + 5, currentY + 4, { width: col.amt - col.sl - 10, align: 'center' });
        doc.text(data.trans_total || '0', col.amt + 5, currentY + 4, { width: col.end - col.amt - 10, align: 'center' });

        currentY += 15;

        // Amount in words
        doc.rect(col.sl, currentY, col.end - col.sl, 25).stroke();
        doc.moveTo(200, currentY).lineTo(200, currentY + 25).stroke();
        doc.font('Times-Bold').fontSize(8.5).text('AMOUNT IN WORDS', col.sl + 5, currentY + 8);
        const totalNum = parseFloat(data.trans_total) || 0;
        doc.text(`RS: ${numberToWords(Math.round(totalNum))}`, 205, currentY + 8, { width: col.end - 210 });

        currentY += 30;
        doc.font('Times-Bold').fontSize(8.5).text('Tax amount payable on reverse charges (in Rs.) : Nil', col.sl, currentY);

        currentY += 60;
        doc.font('Times-Roman').fontSize(7.5).text('Sign of Customer Or His Agent', col.sl, currentY);

        // Service Message (as per image)
        const msgY = currentY - 5;
        doc.font('Times-Bold').fontSize(8.5).text('Get your vehicle serviced at regular intervals.', 40, msgY, { width: 535, align: 'center' });
        const nextDate = data.debit_note_date ? new Date(data.debit_note_date) : new Date();
        nextDate.setMonth(nextDate.getMonth() + 3); // Approx 3 months later
        doc.text(`Next due date for service is ${nextDate.toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata' })}`, 40, msgY + 12, { width: 535, align: 'center' });
        doc.text('Thank You & Happy Riding', 40, msgY + 24, { width: 535, align: 'center' });

        doc.font('Times-Bold').fontSize(7.5).text(brandTitle, col.end - 150, currentY - 10, { width: 150, align: 'center' });
        doc.moveTo(col.end - 140, currentY + 2).lineTo(col.end - 10, currentY + 2).lineWidth(0.5).stroke();
        doc.font('Times-Bold').fontSize(8.5).text('Authorised Signatory', col.end - 150, currentY + 5, { width: 150, align: 'center' });

        currentY += 45;
        doc.moveTo(col.sl, currentY).lineTo(col.end, currentY).dash(2, { space: 2 }).stroke().undash();

        // Footer
        const totalPages = doc.bufferedPageRange().count;
        for (let i = 0; i < totalPages; i++) {
            doc.switchToPage(i);
            const now = new Date();
            const printedText = `Printed On: ${now.toLocaleDateString('en-US', { timeZone: 'Asia/Kolkata', month: 'long', day: 'numeric', year: 'numeric' })}, ${now.toLocaleTimeString('en-US', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hour12: true }).toLowerCase()}`;
            const pageText = `Page ${i + 1}/${totalPages}`;
            doc.font('Times-Roman').fontSize(7.5).text(printedText, 30, 810, { lineBreak: false });
            doc.text(pageText, col.end - 40, 810, { lineBreak: false });
        }

        doc.end();
    } catch (err) {
        console.error('Branch Transfer PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Branch Transfer PDF' });
    }
};

const createBranchTransferPdfByNo = async (req, res) => {
    try {
        const [records] = await db.execute(
            `SELECT lc_id FROM tbl_branch_transfer WHERE debit_note_no = ?`, [req.params.no]
        );
        if (!records.length) return res.status(404).json({ success: false, message: 'Transfer record not found' });
        req.params.id = records[0].lc_id;
        return createBranchTransferPdf(req, res);
    } catch (err) {
        console.error('Branch Transfer PDF Error:', err);
        res.status(500).json({ success: false, message: 'Failed to generate Branch Transfer PDF' });
    }
};

const updateBranchTransfer = async (req, res) => {
    const { id } = req.params;
    const {
        transferNo,
        fromBranchId,
        toBranchId,
        transferDate,
        issueType,
        institutionName,
        institutionAddress,
        items
    } = req.body;

    if (!toBranchId || !items?.[0]) {
        return res.status(400).json({ success: false, message: 'Required fields missing' });
    }

    const firstItem = items[0];
    const chassisNo = (firstItem.chassisNo || '').toString().trim();
    const conn = await db.getConnection();

    try {
        await conn.beginTransaction();

        let amount = Number(firstItem.amount || 0);
        if (chassisNo) {
            const [rateRows] = await conn.execute(
                `SELECT lc_rate FROM purchaseitem WHERE chassis_no = ? ORDER BY purchaseItemId DESC LIMIT 1`,
                [chassisNo]
            );
            if (rateRows.length && rateRows[0].lc_rate != null) {
                amount = Number(rateRows[0].lc_rate);
            }
        }

        // 1. Get existing record to check for chassis change
        const [oldRecords] = await conn.execute(
            `SELECT * FROM tbl_branch_transfer WHERE lc_id = ?`, [id]
        );
        if (!oldRecords.length) {
            await conn.rollback();
            return res.status(404).json({ success: false, message: 'Transfer record not found' });
        }
        const oldData = oldRecords[0];
        const oldChassis = (oldData.chassis_no || '').toString().trim();
        const oldToBranchId = oldData.lnstitute_branch_id;

        // 2. Update the main transfer record
        await conn.execute(
            `UPDATE tbl_branch_transfer SET 
                debit_note_no = ?, ic_branch = ?, lnstitute_branch_id = ?, debit_note_date = ?, issue_type = ?,
                lnstitute_name = ?, institute_addrss = ?, chassis_no = ?, engine_no = ?, vehicle = ?, vehicle_color = ?,
                vehicle_code = ?, trans_total = ?
             WHERE lc_id = ?`,
            [
                transferNo || oldData.debit_note_no,
                fromBranchId || oldData.ic_branch,
                toBranchId,
                transferDate || oldData.debit_note_date,
                issueType || oldData.issue_type,
                institutionName || oldData.lnstitute_name,
                institutionAddress || oldData.institute_addrss,
                chassisNo,
                firstItem.engineNo || oldData.engine_no,
                firstItem.model || oldData.vehicle,
                firstItem.color || firstItem.colour || oldData.vehicle_color,
                firstItem.pCode || oldData.vehicle_code,
                amount || Number(oldData.trans_total || 0),
                id
            ]
        );

        // 3. Handle chassis change logic if needed
        if (oldChassis !== chassisNo || oldToBranchId !== toBranchId) {
            // Revert old chassis status at source
            await conn.execute(
                `UPDATE purchaseitem SET item_status = 'Available' 
                 WHERE chassis_no = ? AND item_status = 'Transfered' 
                   AND purchaseItemId IN (SELECT stock_id FROM (SELECT purchaseItemId as stock_id FROM purchaseitem WHERE chassis_no = ? LIMIT 1) tmp)`,
                [oldChassis, oldChassis]
            );

            // Revert stock counts
            await updateStockQuantity(conn, oldData.product_id, oldData.ic_branch, 1);
            await updateStockQuantity(conn, oldData.product_id, oldToBranchId, -1);

            // Delete destination records for old transfer
            // We identify them by invoiceNo matching the old debit_note_no
            const [oldBills] = await conn.execute(
                `SELECT purchaseItemBillId FROM purchaseitembill WHERE invoiceNo = ?`,
                [oldData.debit_note_no]
            );
            if (oldBills.length) {
                const billId = oldBills[0].purchaseItemBillId;
                await conn.execute(`DELETE FROM purchaseitem WHERE purchaseItemBillId = ?`, [billId]);
                await conn.execute(`DELETE FROM purchaseitembill WHERE purchaseItemBillId = ?`, [billId]);
            }

            // Apply new transfer logic (similar to save)
            if (chassisNo) {
                const [sourceItems] = await conn.execute(
                    `SELECT pi.*, pb.invoiceTime, pb.purcha_vend_addrs, pb.rc_no, pb.rac_date, pb.hsn_code, pb.purc_gstin, pb.purc_basic_total, pb.purc_tax_total, pb.purc_grand_total 
                     FROM purchaseitem pi 
                     LEFT JOIN purchaseitembill pb ON pi.purchaseItemBillId = pb.purchaseItemBillId 
                     WHERE pi.chassis_no = ? AND pi.item_status = 'Available' LIMIT 1`,
                    [chassisNo]
                );
                if (sourceItems.length > 0) {
                    const sourceItem = sourceItems[0];
                    await conn.execute(`UPDATE purchaseitem SET item_status = 'Transfered' WHERE purchaseItemId = ?`, [sourceItem.purchaseItemId]);
                    await updateStockQuantity(conn, sourceItem.product_id, oldData.ic_branch, -1);
                    await updateStockQuantity(conn, sourceItem.product_id, toBranchId, 1);

                    const [branchRows] = await conn.execute(`SELECT branch_name FROM tbl_branch WHERE b_id = ?`, [oldData.ic_branch]);
                    const fromBranchName = branchRows?.[0]?.branch_name || 'Source Branch';

                    const [billResult] = await conn.execute(
                        `INSERT INTO purchaseitembill (
                            invoiceNo, purch_branchId, invoiceDate, pucha_vendorName, bill_status, total_bill_amount,
                            invoiceTime, purcha_vend_addrs, rc_no, rac_date, hsn_code, purc_gstin, purc_basic_total, purc_tax_total, purc_grand_total
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        [
                            transferNo || oldData.debit_note_no, toBranchId, transferDate || new Date(), fromBranchName, 0, Number(firstItem.amount || 0),
                            sourceItem.invoiceTime || '', sourceItem.purcha_vend_addrs || '', sourceItem.rc_no || '', sourceItem.rac_date || null,
                            sourceItem.hsn_code || '', sourceItem.purc_gstin || '', sourceItem.purc_basic_total || 0, sourceItem.purc_tax_total || 0, sourceItem.purc_grand_total || 0
                        ]
                    );
                    const newBillId = billResult.insertId;

                    await conn.execute(
                        `INSERT INTO purchaseitem (purchaseItemBillId, product_id, materialsId, materialName, chassis_no, engine_no, color_name, color_id, p_date, sale_type, lc_rate, branch_transfer, item_status, model_family, item_hsn_code, overall_age) 
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Available', ?, ?, ?)`,
                        [newBillId, sourceItem.product_id, sourceItem.materialsId, sourceItem.materialName, sourceItem.chassis_no, sourceItem.engine_no, sourceItem.color_name, sourceItem.color_id, sourceItem.p_date || transferDate || new Date(), sourceItem.sale_type, Number(firstItem.amount || 0), toBranchId, sourceItem.model_family || null, sourceItem.item_hsn_code || null, sourceItem.overall_age || '']
                    );
                }
            }
        } else {
            // If only metadata changed, update the destination bill amount/date if it exists
            await conn.execute(
                `UPDATE purchaseitembill SET invoiceDate = ?, total_bill_amount = ? 
                 WHERE invoiceNo = ?`,
                [transferDate || oldData.debit_note_date, Number(firstItem.amount || 0), oldData.debit_note_no]
            );
        }

        await conn.commit();
        res.json({ success: true, message: 'Branch transfer updated' });
    } catch (err) {
        await conn.rollback();
        console.error('updateBranchTransfer error:', err);
        res.status(500).json({ success: false, message: 'Failed to update transfer', error: err.message });
    } finally {
        conn.release();
    }
};

module.exports = {
    getNextBranchTransferNo,
    getAvailableStock,
    getInstitutionCustomerName,
    listBranchTransfers,
    getBranchTransfer,
    saveBranchTransfer,
    updateBranchTransfer,
    createBranchTransferPdf,
    createBranchTransferPdfByNo
};
