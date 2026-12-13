import assert from "node:assert/strict"
import { test } from "node:test"
import { supplierNitFromXml } from "../scripts/reporte-informativo-xml.ts"

test("obtiene NIT del proveedor de la factura, sin confundirlo con el receptor", () => {
  const invoice = `<Invoice xmlns:cac="urn:test" xmlns:cbc="urn:test2">
    <cac:AccountingSupplierParty><cbc:CompanyID>12345678901</cbc:CompanyID></cac:AccountingSupplierParty>
    <cac:AccountingCustomerParty><cbc:CompanyID>987654321</cbc:CompanyID></cac:AccountingCustomerParty>
  </Invoice>`
  assert.equal(supplierNitFromXml(invoice), "12345678901")
  assert.equal(supplierNitFromXml(`<AttachedDocument><Description><![CDATA[${invoice}]]></Description></AttachedDocument>`), "12345678901")
  assert.throws(() => supplierNitFromXml("<Invoice><AccountingSupplierParty><CompanyID>1</CompanyID><CompanyID>2</CompanyID></AccountingSupplierParty></Invoice>"), /único NIT/)
  assert.throws(() => supplierNitFromXml("<Invoice/>"), /único NIT/)
})
