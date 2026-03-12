import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const ACCESS_TOKEN = process.env.ACCESS_TOKEN;
const IBGE_URL     = "https://servicodados.ibge.gov.br/api/v1/localidades/municipios";
const SUBMIT_URL   = "https://mynxlubykylncinttggu.functions.supabase.co/ibge-submit";


function normalize(texto) {
  return texto
    .normalize("NFD")                
    .replace(/[\u0300-\u036f]/g, "") 
    .toLowerCase()
    .trim();
}


function similaridadeBigramas(a, b) {
  const bigramas = str => new Set(
    Array.from({ length: str.length - 1 }, (_, i) => str.slice(i, i + 2))
  );

  const bigA = bigramas(a);
  const bigB = bigramas(b);

  const comuns = [...bigA].filter(bg => bigB.has(bg)).length;
  return (2 * comuns) / (bigA.size + bigB.size);
}


function lerInputCsv() {
  const conteudo = fs.readFileSync(path.join(__dirname, "input.csv"), "utf-8");
  const linhas   = conteudo.trim().split("\n").slice(1); 

  return linhas.map(linha => {
    const [municipio, populacao] = linha.split(",");
    return {
      municipio: municipio.trim(),
      populacao: parseInt(populacao.trim()),
    };
  });
}


async function buscarMunicipiosIBGE() {
  const resposta = await fetch(IBGE_URL);
  if (!resposta.ok) throw new Error(`Erro na API do IBGE: ${resposta.status}`);
  return await resposta.json();
}


function montarIndice(municipios) {
  const indice = new Map();

  for (const m of municipios) {

    // pulei municipios com os dados incompletos
    if (!m.microrregiao?.mesorregiao?.UF) continue;

    indice.set(normalize(m.nome), {
      municipio_ibge: m.nome,
      uf:             m.microrregiao.mesorregiao.UF.sigla,
      regiao:         m.microrregiao.mesorregiao.UF.regiao.nome,
      id_ibge:        m.id,
    });
  }

  return indice;
}


function encontrarMunicipio(nome, indice) {
  const normalizado = normalize(nome);

  if (indice.has(normalizado)) {
    return { ...indice.get(normalizado), status: "OK" };
  }

  let melhor      = null;
  let melhorScore = 0;

  for (const [chave, valor] of indice.entries()) {
    const score = similaridadeBigramas(normalizado, chave);
    if (score > melhorScore) {
      melhorScore = score;
      melhor      = valor;
    }
  }

  if (melhorScore >= 0.5) {
    return { ...melhor, status: "OK" };
  }

  return { municipio_ibge: "", uf: "", regiao: "", id_ibge: "", status: "NAO_ENCONTRADO" };
}


function salvarResultadoCsv(linhas) {
  const header   = "municipio_input,populacao_input,municipio_ibge,uf,regiao,id_ibge,status";
  const conteudo = linhas.map(r =>
    [r.municipio_input, r.populacao_input, r.municipio_ibge, r.uf, r.regiao, r.id_ibge, r.status].join(",")
  );

  fs.writeFileSync(
    path.join(__dirname, "resultado.csv"),
    [header, ...conteudo].join("\n"),
    "utf-8"
  );
}


function calcularEstatisticas(linhas) {
  const ok = linhas.filter(r => r.status === "OK");

  const grupos = {};
  for (const r of ok) {
    if (!grupos[r.regiao]) grupos[r.regiao] = [];
    grupos[r.regiao].push(r.populacao_input);
  }

  const medias_por_regiao = {};
  for (const [regiao, populacoes] of Object.entries(grupos)) {
    const soma  = populacoes.reduce((total, v) => total + v, 0);
    const media = soma / populacoes.length;
    medias_por_regiao[regiao] = Math.round(media * 100) / 100;
  }

  return {
    total_municipios:     linhas.length,
    total_ok:             ok.length,
    total_nao_encontrado: linhas.filter(r => r.status === "NAO_ENCONTRADO").length,
    total_erro_api:       linhas.filter(r => r.status === "ERRO_API").length,
    pop_total_ok:         ok.reduce((soma, r) => soma + r.populacao_input, 0),
    medias_por_regiao,
  };
}


async function enviarResultado(stats) {
  const resposta = await fetch(SUBMIT_URL, {
    method: "POST",
    headers: {
      "Content-Type":  "application/json",
      "Authorization": `Bearer ${ACCESS_TOKEN}`,
    },
    body: JSON.stringify({ stats }),
  });

  return await resposta.json();
}


async function main() {
  try {
    const input = lerInputCsv();

    const municipiosIbge = await buscarMunicipiosIBGE();

    const indice = montarIndice(municipiosIbge);

    const resultado     = [];
    const jaEncontrados = new Set();

    for (const row of input) {
      const match     = encontrarMunicipio(row.municipio, indice);
      const duplicado = match.status === "OK" && jaEncontrados.has(match.id_ibge);

      if (duplicado) {
        resultado.push({
          municipio_input: row.municipio,
          populacao_input: row.populacao,
          municipio_ibge: "", uf: "", regiao: "", id_ibge: "",
          status: "NAO_ENCONTRADO",
        });
      } else {
        if (match.status === "OK") jaEncontrados.add(match.id_ibge);
        resultado.push({ municipio_input: row.municipio, populacao_input: row.populacao, ...match });
      }
    }

    salvarResultadoCsv(resultado);

    const stats = calcularEstatisticas(resultado);

    const retorno = await enviarResultado(stats);
    console.log(`Score: ${retorno.score} — ${retorno.feedback}`);

  } catch (erro) {
    console.error("Erro:", erro.message);
  }
}

main();