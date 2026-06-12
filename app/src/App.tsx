import { Route, Routes } from 'react-router-dom';
import { O1Landing } from './screens/O1Landing';
import { O2ConnectChecklist } from './screens/O2ConnectChecklist';
import { O3GenerateProofs } from './screens/O3GenerateProofs';
import { O4ScoreReveal } from './screens/O4ScoreReveal';
import { L1ClassicForm } from './screens/L1ClassicForm';
import { L2LiveTerms } from './screens/L2LiveTerms';
import { L3Confirm } from './screens/L3Confirm';
import { DashboardScreen } from './screens/DashboardScreen';
import { PayScreen } from './screens/PayScreen';
import { ReceiptScreen } from './screens/ReceiptScreen';
import { P3LoanComplete } from './screens/P3LoanComplete';
import { ReputationRoute } from './screens/ReputationRoute';
import { LE1PoolDetail } from './screens/LE1PoolDetail';
import { DepositScreen } from './screens/DepositScreen';
import { WithdrawScreen } from './screens/WithdrawScreen';
import { LenderLoanBookScreen } from './screens/LenderLoanBookScreen';
import { LenderOverviewScreen } from './screens/LenderOverviewScreen';

export function App() {
  return (
    <Routes>
      {/* Onboarding */}
      <Route path="/" element={<O1Landing />} />
      <Route path="/apply/sources" element={<O2ConnectChecklist />} />
      <Route path="/apply/proofs" element={<O3GenerateProofs />} />
      <Route path="/apply/result" element={<O4ScoreReveal />} />

      {/* Application */}
      <Route path="/borrow" element={<L1ClassicForm />} />
      <Route path="/borrow/tune" element={<L2LiveTerms />} />
      <Route path="/borrow/confirm" element={<L3Confirm />} />

      {/* Borrower */}
      <Route path="/loans" element={<DashboardScreen />} />
      <Route path="/loans/:loanId/pay" element={<PayScreen />} />
      <Route path="/loans/:loanId/pay/done" element={<ReceiptScreen />} />
      <Route path="/loans/:loanId/closed" element={<P3LoanComplete />} />
      <Route path="/credit-score" element={<ReputationRoute />} />

      {/* Lender */}
      <Route path="/pool" element={<LenderOverviewScreen />} />
      <Route path="/pool/usdc" element={<LE1PoolDetail />} />
      <Route path="/pool/deposit" element={<DepositScreen />} />
      <Route path="/pool/withdraw" element={<WithdrawScreen />} />
      <Route path="/pool/loans" element={<LenderLoanBookScreen />} />
    </Routes>
  );
}
