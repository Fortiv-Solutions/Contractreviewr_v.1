/**
 * Synthetic sample-document generators. Every document is fictional and is stamped
 * "SYNTHETIC SAMPLE" in the PDF footer. Variants toggle realistic risk features so the
 * review engine has genuine text to analyse (nothing here is a pre-computed finding).
 */
export const SYNTH_FOOTER = "SYNTHETIC SAMPLE - NOT A REAL AGREEMENT";

const CITIES = ["Pune", "Mumbai", "Bengaluru", "Hyderabad", "Chennai", "Ahmedabad", "Gurugram", "Kolkata"];
const COMPANIES = ["Aster Logistics Pvt. Ltd.", "Brightwell Technologies Pvt. Ltd.", "Cobalt Retail Ltd.", "Deltaline Foods Pvt. Ltd.", "Evergreen Infra Ltd.", "Fenwick Pharma Pvt. Ltd.", "Granite Capital Advisors LLP", "Helios Energy Ltd.", "Indus Textiles Pvt. Ltd.", "Juniper Health Services Pvt. Ltd.", "Kestrel Motors Ltd.", "Lumen Media Pvt. Ltd.", "Meridian Hospitality Ltd.", "Nimbus Analytics Pvt. Ltd.", "Orion Packaging Pvt. Ltd."];
const VENDORS = ["Fortiv Solutions Pvt. Ltd.", "Quantum Systems Pvt. Ltd.", "Redwood Consulting LLP", "Sapphire Cloud Services Pvt. Ltd.", "Tandem Facilities Pvt. Ltd."];
const PEOPLE = ["Aarav Mehta", "Diya Nair", "Kabir Sharma", "Ishita Rao", "Rohan Kulkarni", "Ananya Iyer", "Vihaan Desai", "Meera Joshi", "Arjun Bhatia", "Sana Qureshi", "Nikhil Verma", "Tara Menon"];
export const pick = <T,>(a: T[], i: number) => a[i % a.length];
export const companyName = (i: number) => pick(COMPANIES, i);
export const vendorName = (i: number) => pick(VENDORS, i);
export const personName = (i: number) => pick(PEOPLE, i);
export const cityName = (i: number) => pick(CITIES, i);
const inr = (n: number) => `Rs. ${n.toLocaleString("en-IN")}`;
const D = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

export type MsaOpts = { eff?: [number, number, number]; unlimited?: boolean; broadIndemnity?: boolean; unilateralTermination?: boolean; autoRenew?: boolean; payDays?: number; govLaw?: boolean; noLiability?: boolean; perpetualConfidentiality?: boolean; year?: number; months?: number; value?: number };

export function msaText(i: number, o: MsaOpts = {}): string {
  const y = o.year ?? 2025, c = companyName(i), v = vendorName(i), city = cityName(i), months = o.months ?? 24, value = o.value ?? 2400000 + i * 350000;
  const L: string[] = [];
  L.push("MASTER SERVICES AGREEMENT");
  L.push(`This Master Services Agreement is made on ${o.eff ? D(...o.eff) : D(y, 3 + (i % 6), 5 + (i % 20))} (the "Effective Date") by and between ${c}, a company incorporated under the Companies Act, 2013, having its registered office at ${city} (the "Customer") and ${v}, having its office at ${cityName(i + 3)} (the "Service Provider").`);
  L.push("");
  L.push("1. DEFINITIONS");
  L.push('"Services" shall mean the services described in each Statement of Work. "Confidential Information" shall mean all non-public information disclosed by one party to the other.');
  L.push("2. TERM");
  L.push(`This Agreement shall commence on the Effective Date and continue for a term of ${months} months unless terminated earlier in accordance with this Agreement.`);
  if (o.autoRenew) { L.push("3. RENEWAL"); L.push("This Agreement shall automatically renew for successive terms of twelve (12) months unless either party gives ninety (90) days written notice of non-renewal before the end of the then-current term."); }
  L.push("4. FEES AND PAYMENT");
  L.push(`The Customer shall pay the Service Provider total fees of ${inr(value)} under this Agreement. Invoices are payable within ${o.payDays ?? 30} days of receipt. Late payments shall bear interest at ${i % 4 === 0 ? "3% per month" : "1% per month"} until paid.`);
  L.push("5. TERMINATION");
  L.push(o.unilateralTermination
    ? "The Customer may terminate this Agreement at any time for convenience in its sole discretion, with immediate effect and without any liability or compensation to the Service Provider."
    : "Either party may terminate this Agreement for material breach on thirty (30) days written notice if the breach remains uncured. Either party may terminate for convenience on sixty (60) days written notice.");
  L.push("6. CONFIDENTIALITY");
  L.push(`Each party shall not disclose the other's Confidential Information to any third party. ${o.perpetualConfidentiality ? "These obligations shall survive in perpetuity." : "These obligations shall survive for three (3) years after termination."}`);
  L.push("7. INDEMNIFICATION");
  L.push(o.broadIndemnity ? "The Service Provider shall indemnify and hold harmless the Customer from any and all claims, losses, damages and costs whatsoever, regardless of fault or negligence of the Customer." : "Each party shall indemnify the other against third-party claims arising from its breach of this Agreement or its negligence, subject to prompt notice and cooperation.");
  if (!o.noLiability) { L.push("8. LIMITATION OF LIABILITY"); L.push(o.unlimited ? "The Service Provider's liability under this Agreement shall be unlimited and shall not be subject to any cap." : `Each party's aggregate liability under this Agreement shall not exceed the fees paid in the twelve (12) months preceding the claim. Neither party shall be liable for consequential damages.`); }
  L.push("9. INTELLECTUAL PROPERTY");
  L.push("All intellectual property created in the course of the Services shall vest in the Customer. The Service Provider retains ownership of its pre-existing materials.");
  L.push("10. REPRESENTATIONS AND WARRANTIES");
  L.push("Each party represents and warrants that it has full authority to enter into this Agreement.");
  if (o.govLaw !== false) { L.push("11. GOVERNING LAW AND JURISDICTION"); L.push(`This Agreement shall be governed by the laws of India. The courts at ${city} shall have exclusive jurisdiction over any dispute arising out of this Agreement.`); }
  L.push("12. DISPUTE RESOLUTION");
  L.push(`Any dispute shall first be referred to senior management and, failing resolution, to arbitration under the Arbitration and Conciliation Act, 1996. The seat of arbitration shall be ${city}.`);
  L.push("13. MISCELLANEOUS");
  L.push("This Agreement constitutes the entire agreement between the parties. Any waiver must be in writing.");
  L.push("");
  L.push("IN WITNESS WHEREOF the parties have executed this Agreement as of the Effective Date.");
  L.push(`Signed for ${c}: ______________  Name: ${personName(i)}`);
  L.push(`Signed for ${v}: ______________  Name: ${personName(i + 5)}`);
  return L.join("\n");
}

export function ndaText(i: number, o: { perpetual?: boolean; noGovLaw?: boolean } = {}): string {
  const c = companyName(i + 2), v = vendorName(i + 1), city = cityName(i);
  return [
    "MUTUAL NON-DISCLOSURE AGREEMENT",
    `This Non-Disclosure Agreement is entered into on ${D(2025, 1 + (i % 10), 10 + (i % 15))} by and between ${c}, having its office at ${city} (the "Disclosing Party") and ${v}, having its office at ${cityName(i + 2)} (the "Receiving Party").`,
    "1. CONFIDENTIAL INFORMATION",
    '"Confidential Information" means all information disclosed by the Disclosing Party that is marked confidential or would reasonably be understood to be confidential.',
    "2. OBLIGATIONS",
    "The Receiving Party shall not disclose Confidential Information to any third party and shall use it solely for evaluating the proposed business relationship.",
    "3. TERM AND SURVIVAL",
    `This Agreement shall continue for a term of two (2) years. ${o.perpetual ? "The confidentiality obligations shall survive indefinitely." : "The confidentiality obligations survive for three (3) years after expiry."}`,
    "4. TERMINATION",
    "Either party may terminate this Agreement on thirty (30) days written notice.",
    ...(o.noGovLaw ? [] : ["5. GOVERNING LAW", `This Agreement shall be governed by the laws of India. The courts at ${city} shall have exclusive jurisdiction.`]),
    "",
    "IN WITNESS WHEREOF the parties have signed this Agreement.",
    `Signed: ______________ Name: ${personName(i)}    Signed: ______________ Name: ${personName(i + 3)}`,
  ].join("\n");
}

export type SaleOpts = { forfeitPct?: number; noDelayRemedy?: boolean; noTitle?: boolean; badSchedule?: boolean; price?: number; unit?: string };
export function saleAgreementText(i: number, o: SaleOpts = {}): string {
  const dev = companyName(i + 4), buyer = personName(i), city = cityName(i), price = o.price ?? 6500000 + i * 450000;
  const sched = o.badSchedule ? [10, 15, 20, 20, 15, 10] : [10, 20, 20, 20, 20, 10];
  const labels = ["On booking", "On execution of this Agreement", "On completion of plinth", "On completion of slab", "On completion of walls and plaster", "On possession"];
  return [
    "AGREEMENT FOR SALE",
    `This Agreement for Sale is made on ${D(2025, 2 + (i % 9), 3 + (i % 20))} by and between ${dev}, having its registered office at ${city} (the "Developer") and ${buyer}, residing at ${cityName(i + 1)} (the "Purchaser").`,
    "1. THE PROPERTY",
    `The Developer agrees to sell and the Purchaser agrees to purchase Unit No. ${100 + i}, admeasuring ${900 + i * 40} sq. ft. carpet area, in the project "${dev.split(" ")[0]} Heights", ${city} (the "Property").`,
    "2. SALE CONSIDERATION",
    `The total sale consideration for the Property is ${inr(price)} (the "Sale Price"), exclusive of taxes and statutory charges.`,
    "3. PAYMENT SCHEDULE",
    "The Purchaser shall pay the Sale Price in the following instalments:",
    ...sched.map((p, k) => `${labels[k]} - ${p}% of the Sale Price`),
    "4. POSSESSION",
    o.noDelayRemedy ? `The Developer shall endeavour to hand over possession of the Property by ${D(2027, 6, 30)}, subject to force majeure events.` : `The Developer shall hand over possession of the Property by ${D(2027, 6, 30)}. If possession is delayed, the Developer shall pay the Purchaser interest at 9% per annum on all amounts paid for the period of delay.`,
    "5. FORCE MAJEURE",
    "The date of possession shall stand extended for any period of delay caused by events beyond the reasonable control of the Developer, including an extension of up to twelve (12) months.",
    ...(o.noTitle ? [] : ["6. TITLE", "The Developer represents that it has clear and marketable title to the land, free from encumbrances, and shall provide the title report and encumbrance certificate to the Purchaser."]),
    "7. TERMINATION AND FORFEITURE",
    `If the Purchaser defaults in payment for more than sixty (60) days, the Developer may terminate this Agreement and forfeit ${o.forfeitPct ?? 10}% of the Sale Price as liquidated damages and refund the balance without interest.`,
    "8. GOVERNING LAW AND DISPUTES",
    `This Agreement shall be governed by the laws of India. Disputes shall be resolved by arbitration seated at ${city}.`,
    "",
    "IN WITNESS WHEREOF the parties have signed this Agreement.",
    `Signed for the Developer: ______________   Signed by the Purchaser: ______________ (${buyer})`,
  ].join("\n");
}

export function leaseText(i: number, o: { escalation?: number; lockIn?: number; rent?: number } = {}): string {
  const lessor = companyName(i + 6), lessee = companyName(i + 1), city = cityName(i), rent = o.rent ?? 180000 + i * 12000;
  return [
    "LEASE AGREEMENT",
    `This Lease Agreement is made on ${D(2024, 4 + (i % 8), 1 + (i % 25))} by and between ${lessor} (the "Lessor") and ${lessee} (the "Lessee").`,
    "1. DEMISED PREMISES",
    `The Lessor leases to the Lessee office premises admeasuring ${4000 + i * 150} sq. ft. at ${city} (the "Demised Premises").`,
    "2. TERM",
    "The lease shall be for a term of sixty (60) months commencing on 1 May 2024.",
    "3. RENT AND SECURITY DEPOSIT",
    `The Lessee shall pay monthly rent of ${inr(rent)}, payable on or before the 5th of each month. A security deposit of ${inr(rent * 6)} is payable on signing. Rent shall escalate by ${o.escalation ?? 5}% annually.`,
    "4. LOCK-IN",
    `The Lessee shall not terminate this lease during a lock-in period of ${o.lockIn ?? 24} months.`,
    "5. TERMINATION",
    "After the lock-in period either party may terminate this Lease on ninety (90) days written notice.",
    "6. NOTICES",
    "All notices shall be in writing and deemed received three days after dispatch.",
    "7. GOVERNING LAW",
    `This Lease shall be governed by the laws of India and the courts at ${city} shall have exclusive jurisdiction.`,
    "",
    "IN WITNESS WHEREOF the parties have signed this Lease.",
    "Signed: ______________ Lessor    Signed: ______________ Lessee",
  ].join("\n");
}

export function loanAgreementText(i: number, o: { personalGuarantee?: boolean; prepayPct?: number; amount?: number; dscr?: number } = {}): string {
  const borrower = companyName(i), lender = "Northstar Finance Ltd.", amount = o.amount ?? 25000000 + i * 5000000;
  return [
    "LOAN AGREEMENT",
    `This Loan Agreement is made on ${D(2025, 1 + (i % 10), 12)} by and between ${lender} (the "Lender") and ${borrower} (the "Borrower").`,
    "1. FACILITY",
    `The Lender agrees to lend to the Borrower a term loan with a principal amount of ${inr(amount)} for a tenor of sixty (60) months.`,
    "2. INTEREST",
    `The rate of interest shall be a floating rate of MCLR plus 3.25% per annum, payable monthly.`,
    "3. REPAYMENT AND PREPAYMENT",
    `The loan shall be repaid in equal monthly instalments. Prepayment charges of ${o.prepayPct ?? 2}% of the prepaid amount shall apply to any prepayment.`,
    "4. SECURITY",
    `The Facility shall be secured by a first charge on the Borrower's receivables and a mortgage over the Borrower's property.${o.personalGuarantee ? " The directors shall furnish a personal guarantee." : ""}`,
    "5. FINANCIAL COVENANTS",
    `The Borrower shall maintain a debt service coverage ratio of not less than ${o.dscr ?? 1.25}, a debt to equity ratio of not more than 2.5, and a current ratio of not less than 1.2 at all times.`,
    "6. EVENTS OF DEFAULT",
    "Each of the following is an event of default: non-payment, breach of covenants, cross-default under other borrowings, and any material adverse change in the Borrower's business. Upon an event of default the Lender may accelerate the loan.",
    "7. GOVERNING LAW",
    `This Agreement shall be governed by the laws of India. The courts at ${cityName(i)} shall have exclusive jurisdiction.`,
    "",
    "IN WITNESS WHEREOF the parties have signed this Agreement.",
    "Signed for the Lender: ______________   Signed for the Borrower: ______________",
  ].join("\n");
}

export function amendmentText(i: number, newValue: number): string {
  const c = companyName(i), v = vendorName(i);
  return [
    "AMENDMENT NO. 1 TO MASTER SERVICES AGREEMENT",
    `This Amendment No. 1 is made on ${D(2025, 9, 1)} by and between ${c} (the "Customer") and ${v} (the "Service Provider") and amends the original Master Services Agreement between the parties.`,
    "1. FEES",
    `Clause 4 of the original agreement is hereby amended so that total fees shall be ${inr(newValue)}. Invoices are payable within 45 days of receipt.`,
    "2. TERM",
    "The term of the original agreement is extended for a further period of twelve (12) months.",
    "3. GOVERNING LAW",
    "This Amendment is governed by the laws of India.",
    "",
    "IN WITNESS WHEREOF the parties have signed this Amendment.",
    "Signed: ______________   Signed: ______________",
  ].join("\n");
}

export function titleReportText(i: number): string {
  return [
    "TITLE REPORT",
    `Title search report in respect of the land underlying "${companyName(i + 4).split(" ")[0]} Heights", ${cityName(i)}.`,
    "1. CHAIN OF TITLE",
    "The chain of title has been traced for a period of thirty (30) years. The current owner, as per the record of rights, is the Developer. No registered encumbrances were found as per the encumbrance certificate dated 14 February 2025.",
    "2. OBSERVATIONS",
    "A mutation entry is pending for one survey number and should be verified with the revenue authority before completion.",
  ].join("\n");
}

export function paymentScheduleText(i: number, price: number): string {
  const sched: [string, number][] = [["On booking", 10], ["On execution of agreement", 20], ["On completion of plinth", 20], ["On completion of slab", 20], ["On completion of walls", 15], ["On possession", 15]];
  return ["PAYMENT SCHEDULE", `Payment schedule for Unit No. ${100 + i}. Total price ${inr(price)}.`, "1. MILESTONES", ...sched.map(([l, p]) => `${l} - ${p}% - ${inr(Math.round((price * p) / 100))}`)].join("\n");
}
