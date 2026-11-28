-- DropForeignKey
ALTER TABLE "fundings" DROP CONSTRAINT "fundings_walletId_fkey";

-- AddForeignKey
ALTER TABLE "fundings" ADD CONSTRAINT "fundings_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "wallets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
