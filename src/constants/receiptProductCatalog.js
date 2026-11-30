// Nama unik dari kolom Product_Name di dataset/Dataset_indomaret_sales.csv.
export const INDOMARET_CATALOG_PRODUCT_NAMES = Object.freeze([
  "ABC Kecap Manis 620ml",
  "Aqua 600ml",
  "Beras Maknyuss 5kg",
  "Bimoli Minyak Goreng 2L",
  "Frisian Flag Susu Kental Manis",
  "Indomie Goreng",
  "Indomilk UHT 1L",
  "Lifebuoy Body Wash",
  "Milo 1kg",
  "Nabati Wafer",
  "Pantene Shampoo 1L",
  "Pepsodent Toothpaste",
  "Pocari Sweat 500ml",
  "Rexona Deodorant",
  "Sampoerna Mild 16",
  "Sari Roti Tawar",
  "Sedaap Soto",
  "SilverQueen Milk Chocolate",
  "Tolak Angin",
  "Tolako Minuman Herbal",
]);

export const RECEIPT_CATALOG_PRODUCT_NAMES = Object.freeze([
  ...INDOMARET_CATALOG_PRODUCT_NAMES,
  "Fiesta Ready to Go Bakso BBQ 60g",
  "Fiesta Ready to Go Sosis Spicy Korean 60g",
  "Indomie Mi Goreng Rendang 91g",
  "Indomilk Seoul Banana 180ml",
  "Mizone Active 500ml",
  "My Roti Susu 58g",
  "Nescafé Caramel Macchiato 220ml",
  "Rose Brand Tepung Beras 500g",
  "Sunco Minyak Goreng 2L",
  "Ultra Milk Cokelat 250ml",
  "You C1000 Orange Water 500ml",
]);

// Alias literal dari foto dalam dataset/manifests/development.csv.
export const RECEIPT_PRODUCT_ALIASES = Object.freeze({
  "SUNCO MYK 2L": "Sunco Minyak Goreng 2L", // dev-alfamart-01
  "YOU C ORG 500ML": "You C1000 Orange Water 500ml", // dev-alfamart-01
  "MY ROTI SUSU58G": "My Roti Susu 58g", // dev-alfamart-03
  "NSCF CRML 220ML": "Nescafé Caramel Macchiato 220ml", // dev-alfamart-03
  "INDOMIE RDG 91G": "Indomie Mi Goreng Rendang 91g", // dev-alfamidi-01
  "ULTRA CKT 250ML": "Ultra Milk Cokelat 250ml", // dev-alfamidi-04
  "ROSE TEPUNG BERAS500": "Rose Brand Tepung Beras 500g", // dev-indomaret-02
  "INDOMLK KR.BNANA 180": "Indomilk Seoul Banana 180ml", // dev-indomaret-03
  "FIESTA SSG RTG KRN60": "Fiesta Ready to Go Sosis Spicy Korean 60g", // dev-indomaret-03
  "FIESTA BKSO AY BBQ60": "Fiesta Ready to Go Bakso BBQ 60g", // dev-indomaret-03
  "AQUA AIR MNRL 600ML": "Aqua 600ml", // Contoh yang diberikan pengguna.
});
