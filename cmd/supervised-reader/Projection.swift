import Foundation

struct Plan: Codable {
    let site: Site
    var layout: Int
    var fields: [String]

    var valid: Bool {
        let names = Set(fields)
        guard names.count == fields.count, names.isSubset(of: site.fields) else { return false }
        if layout == 0 { return fields.isEmpty }
        guard layout == 1 || layout == 2 else { return false }
        if site == .library { return names == Set(site.fields) }
        return names.contains("Period") && names.count > 1
    }
}

// Single, constant program in a client world. No event registration, eval,
// page-world functions, writes, form access or arbitrary DOM queries from IPC.
// Pointing returns only a field name; reading returns only requested leaves.
let project = #"""
if (location.href !== expected || document.querySelector('form,input,iframe,object,embed,textarea,select,[contenteditable]')) return 'unsupported';
const main = document.querySelector('main'), identity = document.querySelector('#account');
const leaf = node => node && node.childNodes.length === 1 && node.firstChild.nodeType === 3;
function visible(node) {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight &&
        rect.left >= 0 && rect.right <= innerWidth && getComputedStyle(node).visibility === 'visible' &&
        document.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2) === node;
}
if (!leaf(identity) || !visible(identity) || document.querySelectorAll('#account').length !== 1 || identity.textContent !== account) return 'account';
if (!main || main.id !== area || document.querySelectorAll('main').length !== 1 || main.children.length !== schema.length) return 'layout';
const rows = Array.from(main.children);
const version = rows[0].firstElementChild?.textContent === schema[0] ? 1 : 2;
if (layout && version !== layout) return 'layout';
if (version === 2) rows.reverse();
const values = {};
let hit = '';
for (const [i, section] of rows.entries()) {
    const [label, ...cells] = section.children, name = schema[i];
    if (section.tagName !== 'SECTION' || label?.tagName !== 'B' || !leaf(label) || !visible(label) ||
        label.textContent !== name || cells.length !== (area === 'loans' ? 2 : 1) ||
        cells.some(cell => cell.tagName !== 'OUTPUT' || !leaf(cell) || !visible(cell))) return 'layout';
    if (section.contains(document.elementFromPoint(x,y))) hit = name;
    if (approved.includes(name)) {
        const data = cells.map(cell => cell.textContent);
        if (data.some(v => !v || v.length > 120)) return 'unsupported';
        values[name] = data;
    }
}
return {version, hit, values};
"""#
