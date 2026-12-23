import { DocLink, LegalPage, List, MailLink, Section } from './legal-layout';

const UPDATED_AT = '23 de dezembro de 2026';
const mail = <MailLink />;

/** Página pública (fora do login), exigida pelo Google para publicar o login OAuth. */
export default function PrivacyPage() {
  return (
    <LegalPage
      path="/privacidade"
      title="Política de Privacidade"
      meta={`Última atualização: ${UPDATED_AT}`}
      intro={
        <>
          O FinControl é um app de controle financeiro pessoal, mantido por um desenvolvedor independente. Esta página explica, em linguagem
          direta, quais dados o app trata, para quê e como você controla esses dados, conforme a Lei Geral de Proteção de Dados (LGPD, Lei nº
          13.709/2018). O uso do app também segue os <DocLink to="/termos">Termos de Uso</DocLink>.
        </>
      }
    >
      <Section title="Para quem é o FinControl">
        <p>
          O FinControl é destinado a maiores de 18 anos. Não coletamos intencionalmente dados de menores de idade; se identificarmos uma
          conta de menor, ela será excluída.
        </p>
      </Section>

      <Section title="Quais dados coletamos">
        <List>
          <li>
            <strong>Conta:</strong> nome e e-mail. Se você entra com e-mail e senha, a senha é guardada pelo provedor de autenticação apenas
            em formato cifrado (hash) — o FinControl nunca a vê.
          </li>
          <li>
            <strong>Login com Google:</strong> se você escolher essa opção, recebemos do Google apenas seu nome, e-mail e foto de perfil
            públicos. Não acessamos Gmail, Drive, contatos nem nada além disso.
          </li>
          <li>
            <strong>Dados financeiros que você cadastra:</strong> contas, cartões, categorias, lançamentos, recorrências, orçamento,
            metas, empréstimos, dívidas e bens, como imóvel e carro (valores, datas e descrições).
          </li>
          <li>
            <strong>Preferências:</strong> o tema escolhido (claro, escuro ou do sistema).
          </li>
          <li>
            <strong>Assistente com IA:</strong> se você aceitar usar o assistente, guardamos a data em que aceitou. A conversa não é
            guardada pelo FinControl.
          </li>
          <li>
            <strong>Avisos no celular e no navegador:</strong> se você ligar os avisos, guardamos no nosso servidor a inscrição do
            aparelho (o endereço técnico do serviço de avisos do seu navegador) até você desligar os avisos ou sair da conta. Se a sua
            sessão expirar, se outra conta entrar sem você ter saído ou se o pedido para apagá-la falhar, ela pode ficar no servidor
            e é apagada em um envio posterior, se for identificada como inválida ou se o envio falhar após mais de 30 dias sem sucesso.
          </li>
          <li>
            <strong>Modo demonstração:</strong> o botão “Experimentar sem cadastro” cria um usuário anônimo, sem nome real nem e-mail, com
            dados fictícios.
          </li>
          <li>
            <strong>Dados técnicos:</strong> os registros da aplicação guardam só o identificador da requisição, o método, o endereço
            acessado e o resultado. Os provedores de infraestrutura processam dados como o endereço IP para entregar e proteger o serviço
            (por exemplo, para limitar abusos).
          </li>
        </List>
        <p>No seu navegador, o app guarda:</p>
        <List>
          <li>
            <strong>Sessão de login:</strong> mantém você conectado e é apagada ao sair da conta.
          </li>
          <li>
            <strong>Identificador da última conta usada no aparelho:</strong> serve para desligar os avisos dessa conta se outra pessoa
            entrar. É apagado ao sair da conta, depois que os avisos são desligados.
          </li>
          <li>
            <strong>Preferências e lembranças:</strong> o tema, o plano da sua assinatura (para abrir o app mais rápido) e a escolha de
            ocultar os primeiros passos.
          </li>
          <li>
            <strong>Plano de quitação de dívidas:</strong> os juros, as parcelas e o valor por mês que você digitar nessa tela, apagados
            ao sair da conta.
          </li>
          <li>
            <strong>Avisos no celular e no navegador:</strong> se você ligar, a inscrição deste aparelho para recebê-los, cancelada ao
            sair da conta.
          </li>
          <li>
            <strong>Conversa com o assistente:</strong> se você usar, a conversa atual, que fica só na aba aberta e é apagada ao fechar a
            aba ou sair da conta.
          </li>
          <li>
            <strong>Arquivos do próprio app:</strong> telas e imagens, para abrir mais rápido, sem dados seus.
          </li>
        </List>
        <p>
          Se outra conta entrar sem você ter saído, o plano de quitação, os avisos e a conversa da sua conta também são apagados deste
          navegador. As preferências e as lembranças continuam nele depois que você sai. Para apagá-las, limpe os dados do site nas
          configurações do navegador. Não usamos cookies de rastreamento, ferramentas de análise de audiência nem publicidade.
        </p>
      </Section>

      <Section title="Como usamos os dados">
        <p>
          Exclusivamente para o app funcionar: autenticar você, guardar e mostrar suas finanças, calcular saldos e previsões e manter o
          serviço seguro. Não vendemos, não alugamos e não usamos seus dados para anúncios ou para treinar modelos de inteligência
          artificial.
        </p>
        <p>Cada finalidade tem uma base legal na LGPD:</p>
        <List>
          <li>
            <strong>Conta, finanças e demonstração:</strong> execução do serviço que você solicitou (art. 7º, V).
          </li>
          <li>
            <strong>Assistente com IA:</strong> seu consentimento (art. 7º, I), pedido na primeira vez que você abre o assistente.
          </li>
          <li>
            <strong>Segurança:</strong> registros técnicos mínimos e limite de requisições por endereço IP, para evitar abusos e
            proteger as contas, com base no legítimo interesse (art. 7º, IX), sem uso para nenhuma outra finalidade.
          </li>
        </List>
      </Section>

      <Section title="Com quem compartilhamos">
        <p>Somente com os provedores que operam o app, cada um limitado ao necessário:</p>
        <List>
          <li>
            <strong>Supabase:</strong> banco de dados e autenticação, com os dados hospedados em São Paulo (Brasil).
          </li>
          <li>
            <strong>Vercel:</strong> hospedagem do site e da API. A API roda na região de São Paulo (Brasil); a rede de entrega do site e
            os registros técnicos da Vercel podem ser processados fora do Brasil, principalmente nos Estados Unidos, conforme o contrato de
            tratamento de dados da Vercel.
          </li>
          <li>
            <strong>Mercado Pago:</strong> processa os pagamentos da assinatura (cartão e Pix). Os dados do cartão são digitados no
            formulário do próprio Mercado Pago e vão direto para ele; o FinControl não guarda os dados do cartão, só o código da
            assinatura e os 4 últimos dígitos, para mostrar no seu perfil. O Mercado Pago recebe o seu e-mail e trata os dados do
            pagamento conforme a política de privacidade dele. O formulário de pagamento é do Mercado Pago e pode usar armazenamento
            próprio no seu navegador na hora de pagar, também conforme essa política.
          </li>
          <li>
            <strong>Google:</strong> apenas se você usar o login com Google. Essa etapa acontece nos servidores do Google, que podem ficar
            fora do Brasil.
          </li>
          <li>
            <strong>Anthropic:</strong> apenas se você aceitar usar o assistente com IA. Cada pergunta envia à Anthropic, nos Estados
            Unidos, o seu primeiro nome, a lista das suas categorias e tags, a pergunta, as mensagens da conversa e os dados financeiros que o
            assistente consultar para responder (lançamentos, saldos, orçamento, metas, dívidas e bens). Pelos termos da API, a Anthropic não usa esses
            dados para treinar modelos e os guarda por até 30 dias, para segurança. O assistente
            só consulta: não cria, não altera e não apaga nada. Você retira o consentimento na tela do assistente, em “Retirar
            consentimento”.
          </li>
        </List>
        <p>Fora isso, só compartilharíamos dados se uma lei ou ordem judicial exigisse.</p>
      </Section>

      <Section title="Por quanto tempo guardamos">
        <List>
          <li>
            Seus dados ficam guardados enquanto sua conta existir. Em <strong>Perfil → “Excluir minha conta”</strong>, você apaga na hora
            seu perfil, todos os dados financeiros e seu usuário de login.
          </li>
          <li>Contas do modo demonstração e seus dados fictícios são apagados automaticamente após 7 dias.</li>
        </List>
      </Section>

      <Section title="Segurança">
        <p>
          O tráfego é sempre cifrado (HTTPS), e a API só entrega a cada pessoa os dados da própria conta, conferindo a sessão em todas as
          requisições. Nenhum sistema é infalível; se identificarmos um incidente que afete seus dados, você será avisado.
        </p>
      </Section>

      <Section title="Seus direitos">
        <p>
          Pela LGPD, você pode a qualquer momento pedir confirmação de que tratamos seus dados, acesso, correção, portabilidade, exclusão e
          informações sobre compartilhamento, além de revogar o consentimento. A maior parte disso você faz no próprio app (editar perfil e
          lançamentos, excluir a conta); para o restante, escreva para {mail}.
        </p>
      </Section>

      <Section title="Mudanças nesta política">
        <p>Se esta política mudar, a data no topo da página será atualizada.</p>
      </Section>

      <Section title="Contato">
        <p>Dúvidas ou pedidos sobre privacidade: {mail}.</p>
      </Section>
    </LegalPage>
  );
}
